#requires -Version 5.1
<#
  PartsON - міст між панеллю «Зміна» (partson.shop/admin/zmina) і терміналом
  PAX ПриватБанку, підключеним до ПК магазину кабелем USB або через Wi-Fi.

  Що робить:
    * сам знаходить термінал: спершу на USB (віртуальний COM-порт драйвера PAX,
      115200 8N1), потім у мережі магазину (TCP, порт 2000);
    * тримає постійне з'єднання за JSON-протоколом ПриватБанку (повідомлення
      закінчуються байтом 0x00, однаково для USB і Wi-Fi);
    * раз на кілька секунд питає сайт, чи є накладна до оплати (HTTPS, токен моста);
    * надсилає суму на термінал (Purchase), чекає відповідь і повертає її сайту;
    * повернення: Refund за RRN оплати, так само з відповіддю сайту;
    * друкує на PAX чек, який дає сайт (PrintHTML, вмикає ПриватБанк).
      Після успішної оплати сайт сам проводить накладну в 1С. Сліп друкує PAX.
    * Якщо зв'язок обірвався під час оплати, питає термінал GetReceiptInfo за
      ідентифікатором оплати й не надсилає оплату вдруге.

  Найпростіше: у панелі «Зміна» -> «Термінал PAX» завантажте три файли в одну
  папку й запустіть start-partson-pax-bridge.cmd. Файл налаштувань з панелі вже
  містить токен; програма зашифрує його, сама знайде термінал і додасть себе
  в автозапуск Windows.

  Запуск:  start-partson-pax-bridge.cmd (поруч), або
           powershell -NoProfile -ExecutionPolicy Bypass -File partson-pax-bridge.ps1
  Налаштування вручну: -Setup (USB чи Wi-Fi, токен з панелі).
  Перевірка термінала без сайту: -Test.
  Автозапуск при вході у Windows: -InstallAutostart.

  Не запускайте одночасно genericDriverJson чи іншу касову програму для цього
  термінала: PAX приймає лише одне з'єднання.
#>
param(
  [string]$Config = (Join-Path $PSScriptRoot 'partson-pax-bridge.json'),
  [switch]$Setup,
  [switch]$Test,
  [switch]$InstallAutostart
)

$ErrorActionPreference = 'Stop'
$BridgeVersion = '1.2'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$Utf8 = New-Object System.Text.UTF8Encoding($false)
$LogPath = Join-Path $PSScriptRoot 'partson-pax-bridge.log'
$PendingPath = Join-Path $PSScriptRoot 'partson-pax-bridge.pending.json'

function Write-Log([string]$Text) {
  $line = '{0:yyyy-MM-dd HH:mm:ss} {1}' -f (Get-Date), $Text
  Write-Host $line
  try {
    if ((Test-Path $LogPath) -and (Get-Item $LogPath).Length -gt 5MB) { Move-Item $LogPath "$LogPath.old" -Force }
    Add-Content -Path $LogPath -Value $line -Encoding UTF8
  } catch { }
}

# ---- налаштування ---------------------------------------------------------

$OnWindows = ($PSVersionTable.PSEdition -ne 'Core') -or $IsWindows
# DPAPI (this Windows user) on Windows; PowerShell 7 elsewhere (tests) keeps it plain.
function Protect-Text([string]$Plain) {
  if (-not $OnWindows) { return "plain:$Plain" }
  ConvertTo-SecureString -String $Plain -AsPlainText -Force | ConvertFrom-SecureString
}
function Unprotect-Text([string]$Cipher) {
  if ($Cipher.StartsWith('plain:')) { return $Cipher.Substring(6) }
  $secure = ConvertTo-SecureString -String $Cipher
  $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try { [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
}

function Get-Field($Object, [string]$Name, $Default = '') {
  if ($Object -and ($Object.PSObject.Properties.Name -contains $Name) -and $null -ne $Object.$Name -and "$($Object.$Name)" -ne '') { return $Object.$Name }
  return $Default
}

function Save-BridgeConfig {
  $cfg = [ordered]@{
    site = $script:Site
    connection = $script:Connection
    comPort = $script:ComPort
    terminalIp = $script:TerminalIp
    terminalPort = $script:TerminalPort
    merchantId = $script:MerchantId
    refundMerchantId = $script:RefundMerchantId
    lastComPort = $script:LastComPort
    lastIp = $script:LastIp
    token = $script:TokenCipher
  }
  [IO.File]::WriteAllText($Config, ($cfg | ConvertTo-Json), $Utf8)
}

function Set-ConfigFrom($Raw) {
  $script:Site = ([string](Get-Field $Raw 'site' 'https://partson.shop')).TrimEnd('/')
  $connection = [string](Get-Field $Raw 'connection' '')
  # 1.0 configs had only an IP: that is Wi-Fi.
  if (-not $connection) { if (Get-Field $Raw 'terminalIp' '') { $connection = 'wifi' } else { $connection = 'auto' } }
  if (@('auto', 'usb', 'wifi') -notcontains $connection) { $connection = 'auto' }
  $script:Connection = $connection
  $script:ComPort = [string](Get-Field $Raw 'comPort' '')
  $script:TerminalIp = [string](Get-Field $Raw 'terminalIp' '')
  $script:TerminalPort = [int](Get-Field $Raw 'terminalPort' 2000)
  $script:MerchantId = [string](Get-Field $Raw 'merchantId' '0')
  # Empty: the terminal's «Повернення» merchant, found on connect (Select-Merchant).
  $script:RefundMerchantId = [string](Get-Field $Raw 'refundMerchantId' '')
  $script:LastComPort = [string](Get-Field $Raw 'lastComPort' '')
  $script:LastIp = [string](Get-Field $Raw 'lastIp' '')
  $script:TokenCipher = [string](Get-Field $Raw 'token' '')
}

function Invoke-Setup {
  $raw = $null
  if (Test-Path $Config) { try { $raw = [IO.File]::ReadAllText($Config, $Utf8) | ConvertFrom-Json } catch { } }
  Set-ConfigFrom $raw
  Write-Host ''
  Write-Host 'Налаштування моста PartsON -> PAX' -ForegroundColor Cyan
  Write-Host 'Як термінал підключено до цього ПК?'
  Write-Host '  1 - кабелем USB'
  Write-Host '  2 - через Wi-Fi (або мережевий кабель)'
  Write-Host '  Enter - знайти автоматично (спершу USB, потім Wi-Fi)'
  $choice = (Read-Host 'Ваш вибір').Trim()
  $script:ComPort = ''
  $script:TerminalIp = ''
  if ($choice -eq '1') {
    $script:Connection = 'usb'
    $ports = @(Get-ComPortList)
    if ($ports.Count -eq 0) {
      Write-Host 'COM-портів не знайдено. Встановіть драйвер USB для PAX (його дає банк) і перепідключіть кабель.' -ForegroundColor Yellow
    } else {
      Write-Host 'Знайдені порти:'; foreach ($p in $ports) { Write-Host "  $($p.port)  $($p.name)" }
    }
    $script:ComPort = (Read-Host 'COM-порт (Enter - знайти автоматично)').Trim().ToUpper()
  } elseif ($choice -eq '2') {
    $script:Connection = 'wifi'
    Write-Host 'IP-адресу видно в налаштуваннях Wi-Fi на PAX або в роутері.'
    $script:TerminalIp = (Read-Host 'IP-адреса термінала (Enter - знайти в мережі)').Trim()
    $port = (Read-Host 'Порт касового суміщення [2000]').Trim()
    if ($port) { $script:TerminalPort = [int]$port } else { $script:TerminalPort = 2000 }
  } else {
    $script:Connection = 'auto'
  }
  $hint = ''
  if ($script:TokenCipher) { $hint = ' (Enter - залишити поточний)' }
  Write-Host 'Токен: у панелі «Зміна» -> значок PAX -> «Підключити програму-міст» -> «Скопіювати токен».'
  $token = (Read-Host "Токен моста$hint").Trim()
  if ($token) { $script:TokenCipher = Protect-Text $token }
  if (-not $script:TokenCipher) { throw 'Потрібен токен моста з панелі «Зміна»' }
  Save-BridgeConfig
  Write-Host "Збережено: $Config (токен зашифровано для цього користувача Windows)" -ForegroundColor Green
  $script:Token = Unprotect-Text $script:TokenCipher
  try {
    Connect-Terminal
    Write-Host "Термінал знайдено: $($script:Info.vendor) $($script:Info.model), $($script:Info.address)" -ForegroundColor Green
    Close-Terminal
  } catch {
    Write-Host "Термінал поки не відповідає: $($_.Exception.Message)" -ForegroundColor Yellow
  }
}

# The panel's «Файл налаштувань» may land as partson-pax-bridge (1).json.
function Find-DownloadedConfig {
  if (Test-Path $Config) { return $null }
  $found = Get-ChildItem -Path $PSScriptRoot -Filter 'partson-pax-bridge*.json' -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -notlike '*pending*' } | Sort-Object LastWriteTime -Descending | Select-Object -First 1
  return $found
}

function Read-BridgeConfig {
  $downloaded = Find-DownloadedConfig
  if ($downloaded) {
    Move-Item -Path $downloaded.FullName -Destination $Config -Force
  } elseif (-not (Test-Path $Config)) {
    Invoke-Setup
  }
  $raw = [IO.File]::ReadAllText($Config, $Utf8) | ConvertFrom-Json
  Set-ConfigFrom $raw
  if (-not $script:TokenCipher) { throw "У $Config немає токена: запустіть з -Setup" }
  $script:Token = Unprotect-Text $script:TokenCipher
  # A token from the panel's file arrives plain: encrypt it for this Windows user
  # and, on that first run, start the bridge with Windows.
  if ($OnWindows -and $script:TokenCipher.StartsWith('plain:')) {
    $script:TokenCipher = Protect-Text $script:Token
    Save-BridgeConfig
    Write-Log 'Токен з панелі зашифровано для цього користувача Windows'
    try { Install-Autostart } catch { Write-Log "Автозапуск не додано: $($_.Exception.Message)" }
  }
}

function Install-Autostart {
  $startup = [Environment]::GetFolderPath('Startup')
  $cmd = Join-Path $PSScriptRoot 'start-partson-pax-bridge.cmd'
  if (-not (Test-Path $cmd)) {
    $text = "@echo off`r`ncd /d `"%~dp0`"`r`npowershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Minimized -File `"%~dp0partson-pax-bridge.ps1`"`r`n"
    [IO.File]::WriteAllText($cmd, $text, (New-Object System.Text.ASCIIEncoding))
  }
  $shell = New-Object -ComObject WScript.Shell
  $link = $shell.CreateShortcut((Join-Path $startup 'PartsON PAX bridge.lnk'))
  $link.TargetPath = $cmd
  $link.WorkingDirectory = $PSScriptRoot
  $link.WindowStyle = 7
  $link.Save()
  Write-Log "Автозапуск увімкнено: ярлик «PartsON PAX bridge» у $startup"
}

# ---- з'єднання з терміналом: USB (COM) або TCP ----------------------------

$script:Link = $null      # @{ kind = 'tcp'|'serial'; client; stream; serial }
$script:Target = $null    # @{ kind = 'tcp'|'serial'; ip; port; com }
$script:Buffer = New-Object System.Collections.Generic.List[byte]
$script:Info = @{ connected = $false; vendor = ''; model = ''; address = ''; connection = ''; error = ''; version = $BridgeVersion }

function Close-Terminal {
  $link = $script:Link
  $script:Link = $null
  if ($link) {
    try { if ($link.stream) { $link.stream.Close() } } catch { }
    try { if ($link.client) { $link.client.Close() } } catch { }
    try { if ($link.serial) { $link.serial.Close(); $link.serial.Dispose() } } catch { }
  }
  $script:Buffer.Clear()
}

function Open-Link($Target, [int]$ConnectMs = 5000) {
  Close-Terminal
  if ($Target.kind -eq 'serial') {
    $serial = New-Object System.IO.Ports.SerialPort($Target.com, 115200, ([IO.Ports.Parity]::None), 8, ([IO.Ports.StopBits]::One))
    $serial.Handshake = [IO.Ports.Handshake]::None
    $serial.ReadTimeout = 500
    $serial.WriteTimeout = 3000
    try { $serial.Open() } catch { $serial.Dispose(); throw "Порт $($Target.com) недоступний: $($_.Exception.Message)" }
    # USB drivers of terminals expect DTR/RTS up; a port without these lines just skips it.
    try { $serial.DtrEnable = $true; $serial.RtsEnable = $true } catch { }
    try { $serial.DiscardInBuffer() } catch { }
    $script:Link = @{ kind = 'serial'; serial = $serial }
    return
  }
  $client = New-Object System.Net.Sockets.TcpClient
  $async = $client.BeginConnect($Target.ip, $Target.port, $null, $null)
  if (-not $async.AsyncWaitHandle.WaitOne($ConnectMs)) { $client.Close(); throw "PAX $($Target.ip):$($Target.port) не відповідає" }
  $client.EndConnect($async)
  $client.NoDelay = $true
  $client.Client.SetSocketOption([Net.Sockets.SocketOptionLevel]::Socket, [Net.Sockets.SocketOptionName]::KeepAlive, $true)
  $script:Link = @{ kind = 'tcp'; client = $client; stream = $client.GetStream() }
}

function Send-Terminal($Message, [switch]$Handshake) {
  if (-not $script:Link) { throw 'PAX не підключено' }
  $json = $Message | ConvertTo-Json -Compress -Depth 6
  $bytes = New-Object System.Collections.Generic.List[byte]
  if ($Handshake) { $bytes.Add(0) }
  $bytes.AddRange($Utf8.GetBytes($json))
  $bytes.Add(0)
  $array = $bytes.ToArray()
  if ($script:Link.kind -eq 'serial') {
    $script:Link.serial.Write($array, 0, $array.Length)
  } else {
    $script:Link.stream.Write($array, 0, $array.Length)
    $script:Link.stream.Flush()
  }
}

# Reads what has arrived into $script:Buffer: the byte count, 0 when nothing.
# Throws when the terminal closed the connection or the USB cable was pulled.
function Receive-Link([byte[]]$Chunk) {
  $link = $script:Link
  if (-not $link) { throw 'PAX не підключено' }
  if ($link.kind -eq 'serial') {
    if (-not $link.serial.IsOpen) { throw 'USB-з''єднання з PAX зникло' }
    $available = $link.serial.BytesToRead
    if ($available -le 0) { return 0 }
    $read = $link.serial.Read($Chunk, 0, [Math]::Min($available, $Chunk.Length))
  } else {
    if (-not $link.stream.DataAvailable) {
      $socket = $link.client.Client
      if (-not $link.client.Connected -or ($socket.Poll(0, [Net.Sockets.SelectMode]::SelectRead) -and $socket.Available -eq 0)) { throw 'PAX закрив з''єднання' }
      return 0
    }
    $read = $link.stream.Read($Chunk, 0, $Chunk.Length)
    if ($read -le 0) { throw 'PAX закрив з''єднання' }
  }
  for ($i = 0; $i -lt $read; $i++) { $script:Buffer.Add($Chunk[$i]) }
  return $read
}

# Next whole JSON message (up to the 0x00 delimiter) or $null after TimeoutMs.
function Read-Terminal([int]$TimeoutMs) {
  $deadline = [DateTime]::UtcNow.AddMilliseconds($TimeoutMs)
  $chunk = New-Object byte[] 4096
  while ($true) {
    $end = $script:Buffer.IndexOf([byte]0)
    if ($end -ge 0) {
      $data = $script:Buffer.GetRange(0, $end).ToArray()
      $script:Buffer.RemoveRange(0, $end + 1)
      if ($data.Length -eq 0) { continue }
      $text = $Utf8.GetString($data)
      try { return ($text | ConvertFrom-Json) } catch { Write-Log "PAX: незрозуміла відповідь: $text"; continue }
    }
    if ((Receive-Link $chunk) -gt 0) { continue }
    if ([DateTime]::UtcNow -ge $deadline) { return $null }
    Start-Sleep -Milliseconds 40
  }
}

function Wait-Method([string]$Method, [int]$TimeoutMs, [string]$MsgType = '') {
  $deadline = [DateTime]::UtcNow.AddMilliseconds($TimeoutMs)
  while ([DateTime]::UtcNow -lt $deadline) {
    $left = [int]($deadline - [DateTime]::UtcNow).TotalMilliseconds
    $message = Read-Terminal ([Math]::Max(50, $left))
    if (-not $message) { continue }
    if ($message.method -eq $Method -and (-not $MsgType -or $message.params.msgType -eq $MsgType)) { return $message }
  }
  return $null
}

function Format-Target($Target) {
  if ($Target.kind -eq 'serial') { return "$($Target.com) (USB)" }
  return "$($Target.ip):$($Target.port) (Wi-Fi)"
}

# Does a PAX answer PingDevice here? Leaves nothing open.
function Test-Target($Target, [int]$TimeoutMs = 2500) {
  try {
    Open-Link $Target 1500
    Send-Terminal @{ method = 'PingDevice'; step = 0 } -Handshake
    $ping = Wait-Method 'PingDevice' $TimeoutMs
    return [bool]$ping
  } catch {
    Write-Log "Пошук PAX: $(Format-Target $Target) - $($_.Exception.Message)"
    return $false
  } finally {
    Close-Terminal
  }
}

# COM ports, PAX / USB ones first. PARTSON_PAX_PORTS (a;b) overrides the list (tests).
function Get-ComPortList {
  if ($env:PARTSON_PAX_PORTS) {
    return @($env:PARTSON_PAX_PORTS -split ';' | Where-Object { $_ } | ForEach-Object { [pscustomobject]@{ port = $_; name = '' } })
  }
  $items = @()
  if ($OnWindows) {
    try {
      $items = @(Get-CimInstance -ClassName Win32_PnPEntity -Filter "Name LIKE '%(COM%'" -ErrorAction Stop | ForEach-Object {
        if ($_.Name -match '\((COM\d+)\)') { [pscustomobject]@{ port = $Matches[1]; name = [string]$_.Name } }
      })
    } catch { }
  }
  if ($items.Count -eq 0) {
    $items = @([System.IO.Ports.SerialPort]::GetPortNames() | Sort-Object -Unique | ForEach-Object { [pscustomobject]@{ port = $_; name = '' } })
  }
  $items = @($items | Where-Object { $_.name -notmatch 'Bluetooth' -and $_.port -notmatch 'Bluetooth' })
  $rank = { param($item) if ($item.name -match 'PAX') { 0 } elseif ($item.name -match 'USB|CDC|Serial') { 1 } else { 2 } }
  return @($items | Sort-Object -Property @{ Expression = { & $rank $_ } }, port)
}

function Find-UsbTerminal {
  $ports = @(Get-ComPortList)
  if ($script:LastComPort) { $ports = @($ports | Sort-Object -Property @{ Expression = { if ($_.port -eq $script:LastComPort) { 0 } else { 1 } } }) }
  foreach ($item in $ports) {
    $target = @{ kind = 'serial'; com = $item.port }
    if (Test-Target $target) { return $target }
  }
  if ($ports.Count -eq 0) { throw 'USB: COM-порт термінала не знайдено. Встановіть драйвер USB для PAX (його дає банк) і перепідключіть кабель' }
  throw "USB: PAX не відповів на портах $(@($ports | ForEach-Object { $_.port }) -join ', '). Перевірте, що банк увімкнув «Касове суміщення» через USB"
}

# Local IPv4 /24 networks of this PC.
function Get-LocalPrefixes {
  # PARTSON_PAX_NETWORKS (192.168.1;10.0.0, or none) overrides the list (tests).
  if ($env:PARTSON_PAX_NETWORKS) { return @($env:PARTSON_PAX_NETWORKS -split ';' | Where-Object { $_ -and $_ -ne 'none' }) }
  $prefixes = @()
  foreach ($nic in [Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()) {
    if ($nic.OperationalStatus -ne 'Up' -or $nic.NetworkInterfaceType -eq 'Loopback') { continue }
    foreach ($address in $nic.GetIPProperties().UnicastAddresses) {
      if ($address.Address.AddressFamily -ne 'InterNetwork') { continue }
      $text = $address.Address.ToString()
      if ($text.StartsWith('169.254.') -or $text.StartsWith('127.')) { continue }
      $prefixes += ($text -replace '\.\d+$', '')
    }
  }
  return @($prefixes | Sort-Object -Unique)
}

# Who listens on the protocol port in the shop network (all at once, ~1.5 s).
function Find-WifiTerminal {
  $port = $script:TerminalPort
  if ($script:LastIp) {
    $target = @{ kind = 'tcp'; ip = $script:LastIp; port = $port }
    if (Test-Target $target) { return $target }
  }
  $candidates = @()
  foreach ($prefix in (Get-LocalPrefixes)) {
    $attempts = @()
    for ($i = 1; $i -le 254; $i++) {
      $client = New-Object System.Net.Sockets.TcpClient
      try { $attempts += @{ ip = "$prefix.$i"; client = $client; async = $client.BeginConnect("$prefix.$i", $port, $null, $null) } } catch { $client.Close() }
    }
    Start-Sleep -Milliseconds 1500
    foreach ($attempt in $attempts) {
      if ($attempt.async.IsCompleted -and $attempt.client.Connected) { $candidates += $attempt.ip }
      try { $attempt.client.Close() } catch { }
    }
  }
  foreach ($ip in $candidates) {
    $target = @{ kind = 'tcp'; ip = $ip; port = $port }
    if (Test-Target $target) { return $target }
  }
  throw "Wi-Fi: PAX не знайдено в мережі (порт $port). Перевірте, що термінал у тій самій Wi-Fi мережі, або вкажіть його IP через -Setup"
}

function Resolve-Target {
  switch ($script:Connection) {
    'usb' {
      if ($script:ComPort) { return @{ kind = 'serial'; com = $script:ComPort } }
      return (Find-UsbTerminal)
    }
    'wifi' {
      if ($script:TerminalIp) { return @{ kind = 'tcp'; ip = $script:TerminalIp; port = $script:TerminalPort } }
      return (Find-WifiTerminal)
    }
    default {
      $errors = @()
      try { return (Find-UsbTerminal) } catch { $errors += $_.Exception.Message }
      if ($script:TerminalIp) { return @{ kind = 'tcp'; ip = $script:TerminalIp; port = $script:TerminalPort } }
      try { return (Find-WifiTerminal) } catch { $errors += $_.Exception.Message }
      throw ($errors -join '. ')
    }
  }
}

function Save-LastTarget($Target) {
  $changed = $false
  if ($Target.kind -eq 'serial' -and $script:LastComPort -ne $Target.com) { $script:LastComPort = $Target.com; $changed = $true }
  if ($Target.kind -eq 'tcp' -and $script:LastIp -ne $Target.ip) { $script:LastIp = $Target.ip; $changed = $true }
  if ($changed) { try { Save-BridgeConfig } catch { } }
}

# Reference scheme from the protocol (the same for USB/COM): handshake
# (PingDevice with a leading 0x00), disconnect, identify, disconnect, then one
# permanent connection.
function Connect-Terminal {
  if (-not $script:Target) { $script:Target = Resolve-Target }
  $target = $script:Target
  try {
    Open-Link $target
    Send-Terminal @{ method = 'PingDevice'; step = 0 } -Handshake
    $ping = Wait-Method 'PingDevice' 5000
    if (-not $ping) { throw 'PAX не відповів на PingDevice: увімкніть «Касове суміщення» на терміналі' }
    if ($ping.params.responseCode -and $ping.params.responseCode -ne '0000') { throw "PAX PingDevice: код $($ping.params.responseCode)" }
    Close-Terminal
    Start-Sleep -Milliseconds 1000

    Open-Link $target
    Send-Terminal @{ method = 'ServiceMessage'; step = 0; params = @{ msgType = 'identify' } }
    $identify = Wait-Method 'ServiceMessage' 5000 'identify'
    Close-Terminal
    Start-Sleep -Milliseconds 300

    Open-Link $target
  } catch {
    # A found (not configured) port or address may change: search again next time.
    Close-Terminal
    $script:Target = $null
    throw
  }
  $script:Info.connected = $true
  $script:Info.error = ''
  $script:Info.address = Format-Target $target
  if ($target.kind -eq 'serial') { $script:Info.connection = 'usb' } else { $script:Info.connection = 'wifi' }
  if ($identify) {
    $script:Info.vendor = [string]$identify.params.vendor
    $script:Info.model = [string]$identify.params.model
  }
  Select-Merchant
  $script:LastHealth = [DateTime]::UtcNow
  Save-LastTarget $target
  Write-Log "PAX підключено: $($script:Info.vendor) $($script:Info.model) $($script:Info.address)"
}

# The terminal numbers its merchants (e.g. 1 «Оплата», 5 «Повернення»). A merchantId
# the terminal does not have would fail every payment: take the payment one.
function Select-Merchant {
  try {
    Send-Terminal @{ method = 'ServiceMessage'; step = 0; params = @{ msgType = 'getMerchantList' } }
    $list = Wait-Method 'ServiceMessage' 4000 'getMerchantList'
  } catch { return }
  if (-not $list -or -not $list.params) { return }
  $merchants = @($list.params.PSObject.Properties | Where-Object { $_.Name -match '^\d+$' })
  if ($merchants.Count -eq 0) { return }
  # Refunds: the terminal's «Повернення» merchant when it has one, else the payment merchant.
  if (-not $script:RefundMerchantId) {
    $refund = @($merchants | Where-Object { [string]$_.Value -match 'Повернення|Refund' })
    if ($refund.Count -gt 0) { $script:RefundMerchantId = $refund[0].Name; Write-Log "Мерчант для повернень: $($refund[0].Name) ($($refund[0].Value))" }
  }
  if ($merchants | Where-Object { $_.Name -eq $script:MerchantId }) { return }
  $pick = @($merchants | Where-Object { [string]$_.Value -match 'Оплата|Продаж|Purchase|Payment' })
  if ($pick.Count -eq 0) { $pick = @($merchants | Where-Object { [string]$_.Value -notmatch 'Повернення|Refund' }) }
  if ($pick.Count -eq 0) { return }
  Write-Log "Мерчант для оплати: $($pick[0].Name) ($($pick[0].Value)) замість $($script:MerchantId)"
  $script:MerchantId = $pick[0].Name
}

# Idle health check: status request, a terminal that does not answer is reconnected.
function Test-TerminalHealth {
  if ((([DateTime]::UtcNow) - $script:LastHealth).TotalSeconds -lt 30) { return }
  $script:LastHealth = [DateTime]::UtcNow
  Send-Terminal @{ method = 'ServiceMessage'; step = 0; params = @{ msgType = 'getLastStatMsgCode' } }
  $answer = Wait-Method 'ServiceMessage' 5000 'getLastStatMsgCode'
  if (-not $answer) { throw 'PAX не відповідає на перевірку стану' }
}

function Set-TerminalDown([string]$Reason) {
  if ($script:Info.connected -or $script:Info.error -ne $Reason) { Write-Log "PAX недоступний: $Reason" }
  $script:Info.connected = $false
  $script:Info.error = $Reason
  Close-Terminal
}

# ---- сайт ----------------------------------------------------------------

function Invoke-Site($Body, [int]$TimeoutSec = 40) {
  $json = $Body | ConvertTo-Json -Compress -Depth 6
  $response = Invoke-WebRequest -UseBasicParsing -Method Post -Uri "$($script:Site)/api/shift-bridge" `
    -Headers @{ Authorization = "Bearer $($script:Token)" } -ContentType 'application/json; charset=utf-8' `
    -Body $Utf8.GetBytes($json) -TimeoutSec $TimeoutSec
  $text = $Utf8.GetString($response.RawContentStream.ToArray())
  return ($text | ConvertFrom-Json)
}

function Get-StatusCode($ErrorRecord) {
  try { return [int]$ErrorRecord.Exception.Response.StatusCode } catch { return 0 }
}

# Results the site has not confirmed yet survive a restart of the bridge.
function Read-Pending {
  if (-not (Test-Path $PendingPath)) { return }
  try {
    # foreach unrolls the array: PowerShell 5.1 returns a JSON array as one object.
    foreach ($item in (ConvertFrom-Json -InputObject ([IO.File]::ReadAllText($PendingPath, $Utf8)))) { $item }
  } catch { }
}
function Write-Pending($Items) {
  if (@($Items).Count -eq 0) { Remove-Item $PendingPath -ErrorAction SilentlyContinue; return }
  [IO.File]::WriteAllText($PendingPath, (ConvertTo-Json @($Items) -Depth 6), $Utf8)
}

function Send-Result([string]$Id, $Result) {
  $items = @(Read-Pending) + @([pscustomobject]@{ id = $Id; result = $Result })
  Write-Pending $items
  Send-PendingResults
}

function Send-PendingResults {
  $left = @()
  foreach ($item in @(Read-Pending)) {
    try {
      Invoke-Site @{ op = 'result'; id = $item.id; result = $item.result } 60 | Out-Null
      Write-Log "Результат оплати $($item.id) передано сайту"
    } catch {
      $code = Get-StatusCode $_
      if ($code -eq 404 -or $code -eq 400) { Write-Log "Сайт не прийняв результат $($item.id) (код $code)"; continue }
      $left += $item
    }
  }
  Write-Pending $left
}

# ---- оплата --------------------------------------------------------------

function Get-Last4([string]$Pan) {
  $digits = ($Pan -replace '\D', '')
  if ($digits.Length -ge 4) { return $digits.Substring($digits.Length - 4) }
  return ''
}

function Convert-Answer($Message, [string]$Id) {
  $p = $Message.params
  $description = [string]$Message.errorDescription
  if (-not $description) { $description = [string]$Message.errorDecsription }
  $code = [string]$p.responseCode
  return @{
    approved = ((-not $Message.error) -and $code -eq '0000')
    responseCode = $code
    approvalCode = [string]$p.approvalCode
    rrn = [string]$p.rrn
    receiptNumber = [string]$p.invoiceNumber
    cardMask = (Get-Last4 ([string]$p.pan))
    amount = [string]$p.amount
    message = $description
  }
}

# After a broken connection: ask the terminal what happened to this payment.
function Resolve-LostPayment([string]$Id) {
  for ($attempt = 1; $attempt -le 3; $attempt++) {
    try {
      Connect-Terminal
      Send-Terminal @{ method = 'GetReceiptInfo'; step = 0; params = @{ invoiceNumber = ''; ecrRequestId = $Id } }
      $answer = Wait-Method 'GetReceiptInfo' 15000
      if ($answer -and [string]$answer.params.ecrRequestId -eq $Id) {
        $result = Convert-Answer $answer $Id
        Write-Log "Оплату $Id відновлено з термінала: код $($result.responseCode)"
        return $result
      }
      if ($answer) { break }
    } catch {
      Set-TerminalDown $_.Exception.Message
      Start-Sleep -Seconds 3
    }
  }
  return @{ approved = $false; uncertain = $true; message = 'Зв''язок з PAX обірвався під час операції. Перевірте чек на терміналі' }
}

function Invoke-Payment($Payment) {
  $id = [string]$Payment.id
  $amount = [string]$Payment.amount
  $refund = ([string]$Payment.kind -eq 'refund')
  $label = $(if ($refund) { 'Повернення' } else { 'Оплата' })
  if ($amount -notmatch '^\d+\.\d{2}$') {
    Send-Result $id @{ approved = $false; message = "Невірна сума: $amount" }
    return
  }
  if ($refund -and [string]$Payment.rrn -notmatch '^\d{6,24}$') {
    Send-Result $id @{ approved = $false; message = 'Немає RRN оплати для повернення' }
    return
  }
  Write-Log "$label $id накладна $($Payment.invoiceNumber): $amount грн -> PAX"

  # Drop stale messages before the operation.
  try { while (Read-Terminal 50) { } } catch { }

  if ($refund) {
    $merchant = $(if ($script:RefundMerchantId) { $script:RefundMerchantId } else { $script:MerchantId })
    $method = 'Refund'
    $request = @{
      method = 'Refund'; step = 0
      params = @{ amount = $amount; discount = ''; merchantId = $merchant; rrn = [string]$Payment.rrn; ecrRequestId = $id; subMerchant = '' }
    }
  } else {
    $method = 'Purchase'
    $request = @{
      method = 'Purchase'; step = 0
      params = @{ amount = $amount; discount = ''; merchantId = $script:MerchantId; facepay = 'false'; ecrRequestId = $id }
    }
  }
  try {
    Send-Terminal $request
  } catch {
    # Nothing reached the terminal: it is safe to report a decline.
    Set-TerminalDown $_.Exception.Message
    Send-Result $id @{ approved = $false; message = "Не вдалося надіслати суму на PAX: $($_.Exception.Message)" }
    return
  }

  $deadline = [DateTime]::UtcNow.AddMinutes(3)
  $nextCheck = [DateTime]::UtcNow.AddSeconds(2)
  $interrupted = $false
  $result = $null
  while ($true) {
    try {
      $message = Read-Terminal 500
    } catch {
      Set-TerminalDown $_.Exception.Message
      $result = Resolve-LostPayment $id
      break
    }
    if ($message) {
      if ($message.method -eq $method) { $result = Convert-Answer $message $id; break }
      if ($message.method -eq 'ServiceMessage' -and $message.params.msgType -eq 'deviceBusy') {
        $result = @{ approved = $false; message = 'PAX зайнятий іншою операцією. Завершіть її на терміналі й повторіть' }
        break
      }
    }
    $now = [DateTime]::UtcNow
    if ($now -ge $nextCheck -and -not $interrupted) {
      $nextCheck = $now.AddSeconds(2)
      try {
        $answer = Invoke-Site @{ op = 'poll'; terminal = $script:Info; activeId = $id; wait = $false } 10
        if ($answer.cancel) {
          Write-Log "$label $id скасовано в панелі: interrupt"
          Send-Terminal @{ method = 'ServiceMessage'; step = 0; params = @{ msgType = 'interrupt' } }
          $interrupted = $true
          $deadline = $now.AddSeconds(40)
        }
      } catch { }
    }
    if ($now -ge $deadline) {
      Write-Log "PAX не відповів на операцію $id вчасно"
      $result = Resolve-LostPayment $id
      break
    }
  }
  Write-Log ("{0} {1}: {2} код {3} {4}" -f $label, $id, $(if ($result.approved) { 'СХВАЛЕНО' } else { 'не пройшла' }), $result.responseCode, $result.message)
  Send-Result $id $result
}

# A receipt from the site (fiscal receipt of the sale) printed on the PAX.
function Invoke-Print($Job) {
  $id = [string]$Job.id
  $html = [string]$Job.html
  $ok = $false
  $message = ''
  try {
    try { while (Read-Terminal 50) { } } catch { }
    Send-Terminal @{ method = 'PrintHTML'; step = 0; params = @{ html = $html } }
    $answer = Wait-Method 'PrintHTML' 30000
    if (-not $answer) { $message = 'PAX не відповів на друк' }
    elseif ($answer.error -or ([string]$answer.params.responseCode -and [string]$answer.params.responseCode -ne '0000')) {
      $message = "PAX не надрукував чек: $([string]$answer.errorDescription) (код $([string]$answer.params.responseCode))"
    } else { $ok = $true }
  } catch {
    Set-TerminalDown $_.Exception.Message
    $message = "PAX не надрукував чек: $($_.Exception.Message)"
  }
  Write-Log ("Друк чека {0}: {1}" -f $id, $(if ($ok) { 'OK' } else { $message }))
  try { Invoke-Site @{ op = 'printed'; id = $id; ok = $ok; message = $message } 30 | Out-Null } catch { }
}

# ---- запуск --------------------------------------------------------------

if ($Setup) { Invoke-Setup; exit 0 }
if ($InstallAutostart) { Install-Autostart; exit 0 }
Read-BridgeConfig

if ($Test) {
  Connect-Terminal
  Send-Terminal @{ method = 'ServiceMessage'; step = 0; params = @{ msgType = 'getMerchantList' } }
  $list = Wait-Method 'ServiceMessage' 5000 'getMerchantList'
  Write-Host 'Мерчанти термінала:'; $list.params | Format-List | Out-String | Write-Host
  Close-Terminal
  exit 0
}

Write-Log "Міст PartsON ${BridgeVersion}: сайт $($script:Site), підключення PAX: $($script:Connection)"
$retryAt = [DateTime]::MinValue
while ($true) {
  if (-not $script:Info.connected -and [DateTime]::UtcNow -ge $retryAt) {
    # Searching USB ports and the network takes a few seconds: retry less often.
    try { Connect-Terminal } catch { Set-TerminalDown $_.Exception.Message; $retryAt = [DateTime]::UtcNow.AddSeconds(15) }
  }
  if ($script:Info.connected) {
    try { Test-TerminalHealth } catch { Set-TerminalDown $_.Exception.Message; $retryAt = [DateTime]::UtcNow.AddSeconds(3) }
  }
  if (Test-Path $PendingPath) { Send-PendingResults }
  try {
    $answer = Invoke-Site @{ op = 'poll'; terminal = $script:Info; wait = $script:Info.connected } 40
    if ($answer.payment) { Invoke-Payment $answer.payment }
    elseif ($answer.print) { Invoke-Print $answer.print }
    elseif (-not $script:Info.connected) { Start-Sleep -Seconds 3 }
  } catch {
    $code = Get-StatusCode $_
    if ($code -eq 401) { Write-Log 'Сайт не прийняв токен моста: запустіть з -Setup і вставте новий токен'; Start-Sleep -Seconds 60 }
    else { Write-Log "Сайт недоступний: $($_.Exception.Message)"; Start-Sleep -Seconds 5 }
  }
}
