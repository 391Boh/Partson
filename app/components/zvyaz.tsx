"use client";

import { useRef, useState } from "react";
import { useCustomerDialog } from "app/lib/use-customer-dialog";
import { ArrowLeft, PhoneCall, ShieldCheck, X, Send } from "lucide-react";
import { getAuth } from "firebase/auth";
import {
  getFirestore,
  collection,
  addDoc,
  Timestamp,
} from "firebase/firestore";
import { app } from "../../firebase";
import { notifyTelegramAdmin } from "app/lib/telegram-notify-client";
import { pushGenerateLeadEvent } from "app/lib/gtm";
import WindowHubCover from "app/components/WindowHubCover";
import { getMarketingAttribution } from "app/lib/marketing-attribution";

interface ZvyazProps {
  mode?: "callback" | "vin";
  onClose: () => void;
  onBack?: () => void;
  userData?: {
    name: string;
    phone: string;
  } | null;
}

const Zvyaz: React.FC<ZvyazProps> = ({ onClose, onBack, userData, mode = "callback" }) => {
  const isVin = mode === "vin";
  const dialogRef = useRef<HTMLDivElement>(null);
  useCustomerDialog(dialogRef, onClose);
  const [name, setName] = useState(userData?.name || "");
  const [phone, setPhone] = useState(userData?.phone || "");
  const [message, setMessage] = useState("");
  const [vin, setVin] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [sent, setSent] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading || sent) return;
    setError("");
    const digits = phone.replace(/\D/g, "");
    if (digits.length < 10 || digits.length > 15) {
      setError("Перевірте номер телефону: потрібно від 10 до 15 цифр.");
      return;
    }
    if (isVin && (!/^[A-HJ-NPR-Z0-9]{17}$/.test(vin) || !message.trim())) {
      setError("Вкажіть VIN із 17 латинських літер і цифр та потрібну запчастину. Літери I, O та Q у VIN не використовуються.");
      return;
    }
    setLoading(true);

    try {
      const db = getFirestore(app);
      const auth = getAuth();
      const user = auth.currentUser;
      const requestMessage = isVin ? `Підбір за VIN: ${vin}\nПотрібна деталь: ${message.trim()}` : message.trim();

      await addDoc(collection(db, "zvyaz"), {
        name: name.trim() || "Підбір за VIN",
        phone: phone.trim(),
        message: requestMessage,
        source: isVin ? "vin_request" : "contacts/callback",
        marketingAttribution: getMarketingAttribution(),
        uid: user?.uid || null,
        email: user?.email || null,
        createdAt: Timestamp.now(),
      });
      setSent(true);

      void notifyTelegramAdmin({
        type: "call",
        name,
        phone,
        message: requestMessage,
        source: isVin ? "vin_request" : "contacts/callback",
      });

      pushGenerateLeadEvent({
        lead_source: isVin ? "vin_request" : "contacts_modal",
        lead_type: isVin ? "vin_selection" : "callback_request",
      });
    } catch (error) {
      console.error("❌ Помилка:", error);
      setError("Не вдалося надіслати запит. Ваші дані збережені у формі — спробуйте ще раз.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="callback-title"
      className="customer-window customer-overlay-panel customer-overlay-panel--contact soft-modal-shell soft-panel-glow app-overlay-panel app-overlay-panel--wide app-panel-enter flex min-h-0 flex-col overflow-y-auto overflow-x-hidden"
    >
      <div className="soft-panel-content flex min-h-0 flex-1 flex-col gap-2 p-2 sm:gap-2.5 sm:p-3.5">
        <div className="soft-panel-accent h-1 rounded-full" />

        <div className="cw-hub">
            <WindowHubCover />
          <div className="cw-hub-top">
            <span className="cw-hub-icon" aria-hidden="true">{isVin ? <ShieldCheck size={20} /> : <PhoneCall size={20} />}</span>
            <div className="cw-hub-text">
              <h3 id="callback-title" className="cw-hub-title">{isVin ? "Підбір запчастин за VIN" : "Зворотний дзвінок"}</h3>
              <p className="cw-hub-sub">{isVin ? "Без реєстрації. Перевіримо сумісність і наявність." : "Залиште номер — менеджер передзвонить найближчим часом."}</p>
            </div>
            <button
              onClick={onClose}
              className="app-panel-close-button h-9 w-9 shrink-0 p-1 sm:h-10 sm:w-10"
              aria-label="Закрити"
            >
              <X size={20} strokeWidth={2.3} />
            </button>
          </div>
        </div>

        {sent ? <div className="space-y-4 px-3 py-4">
          <p role="status" className="text-sm text-sky-100">Запит надіслано. Менеджер зв’яжеться з вами за вказаним номером.</p>
          <button type="button" onClick={onClose} className="soft-primary-button min-h-11 w-full px-4 py-2.5">Готово</button>
        </div> : <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col gap-2" aria-busy={loading}>
          <div className="app-panel-scroll min-h-0 flex-1 space-y-2 overflow-y-auto sm:pr-1">
            {isVin && <label className="block text-sm text-sky-100">
              VIN-код
              <input type="text" autoComplete="off" autoCapitalize="characters" spellCheck={false}
                value={vin} onChange={e => setVin(e.target.value.toUpperCase().replace(/\s/g, ""))}
                minLength={17} maxLength={17} pattern="[A-HJ-NPR-Z0-9]{17}" required
                aria-describedby="vin-request-hint" className="soft-field mt-1 min-h-11 px-4 py-2.5" />
              <span id="vin-request-hint" className="mt-1 block text-xs text-sky-100">17 символів із техпаспорта або під лобовим склом.</span>
            </label>}
            <input
              type="text"
              aria-label={isVin ? "Ваше ім’я (необов’язково)" : "Ваше ім’я"}
              autoComplete="name"
              placeholder={isVin ? "Ваше ім’я (необов’язково)" : "Ваше імʼя"}
              value={name}
              onChange={(e) => setName(e.target.value)}
              required={!isVin}
              maxLength={100}
              className="soft-field px-4 py-2.5"
            />

            <label className="block text-sm text-sky-100">
            Ваш телефон
            <input
              type="tel"
              aria-label="Ваш телефон"
              autoComplete="tel"
              placeholder="Ваш телефон"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              required
              maxLength={25}
              className="soft-field mt-1 px-4 py-2.5"
            />
            </label>

            <label className="block text-sm text-sky-100">
            {isVin ? "Яка запчастина потрібна?" : "Коментар (необов’язково)"}
            <textarea
              aria-label={isVin ? "Яка запчастина потрібна?" : "Коментар (необов’язково)"}
              placeholder={isVin ? "Наприклад, передні гальмівні колодки. Додайте артикул, якщо знаєте." : "Коментар (необовʼязково)"}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              required={isVin}
              maxLength={1000}
              className="soft-field mt-1 min-h-[76px] resize-none px-4 py-2.5"
            />
            </label>
            {error && <p role="alert" className="text-sm text-rose-200">{error}</p>}
          </div>

          <div className={onBack ? "grid gap-2 sm:grid-cols-[auto_minmax(0,1fr)]" : "grid gap-2"}>
            {onBack && (
              <button
                type="button"
                onClick={onBack}
                className="soft-secondary-button px-4 py-2.5 text-sm font-semibold"
              >
                <ArrowLeft size={16} />
                Назад
              </button>
            )}
            <button
              type="submit"
              disabled={loading}
              className="soft-primary-button min-h-11 px-4 py-2.5 text-sm font-semibold disabled:cursor-not-allowed"
            >
              <Send size={16} />
              {loading ? "Надсилається..." : isVin ? "Надіслати VIN-запит" : "Замовити звʼязок"}
            </button>
          </div>
        </form>}
      </div>
    </div>
  );
};

export default Zvyaz;
