import Image from "next/image";
import type { CSSProperties } from "react";

const artwork = {
  vin: "/images/home/vin-scan-v1.webp",
  turbo: "/images/home/turbo-assembly-v1.webp",
};

type Props = { subject: keyof typeof artwork };

// The overlay uses the same 960 × 417 coordinates as both cutouts.
export default function HomeGuideArt({ subject }: Props) {
  const src = artwork[subject];
  return (
    <div className="home-guide-art" aria-hidden="true">
      <div
        className={`home-guide-figure home-guide-${subject}`}
        style={{ "--guide-cutout": `url("${src}")` } as CSSProperties}
      >
        <Image src={src} alt="" width={960} height={417} loading="lazy" fetchPriority="low" unoptimized />
        {subject === "vin" && <span className="home-vin-scan" />}
        <svg viewBox="0 0 960 417" fill="none" stroke="currentColor" strokeWidth="2" focusable="false">
          {subject === "vin" ? (
            <>
              <path d="M174 176 89 91H-35M669 145l74-74h137" />
              <circle cx="174" cy="176" r="8" />
              <circle cx="669" cy="145" r="8" />
              <path opacity=".6" d="M-35 81H13M832 61h48M118 389v-25m0 15 437 25m0-11v21" />
            </>
          ) : (
            <>
              <path d="M423 158 506 75h142M727 298l80 80h115" />
              <circle cx="423" cy="158" r="8" />
              <circle cx="727" cy="298" r="8" />
              <path opacity=".6" d="M582 65h66M866 388h56" />
            </>
          )}
        </svg>
      </div>
    </div>
  );
}
