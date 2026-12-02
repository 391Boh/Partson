import type { ReactNode } from "react";

// Shared section type: one responsive scale, a crisp dimensional contour and
// an accent gradient inherited from the section. No extra font or client JS.

type HomeHeadingProps = {
  children: ReactNode;
  id?: string;
  align?: "start" | "center";
  className?: string;
};

export default function HomeHeading({ children, id, align = "start", className = "" }: HomeHeadingProps) {
  const centered = align === "center";
  return (
    <div className={`home-heading-group ${centered ? "flex flex-col items-center text-center" : ""} ${className}`}>
      <h2
        id={id}
        className="font-display home-heading-contour"
      >
        {children}
      </h2>
    </div>
  );
}
