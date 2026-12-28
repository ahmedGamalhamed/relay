import type { ButtonHTMLAttributes, ReactNode } from "react";

type Kind = "main" | "quiet" | "danger";
type Size = "large" | "small";

const kinds: Record<Kind, string> = {
  main: "bg-primary text-on-primary hover:opacity-90",
  quiet: "border border-line text-fg hover:bg-raised",
  danger: "border border-line text-bad hover:bg-raised",
};
const sizes: Record<Size, string> = {
  large: "min-h-11 px-4.5 text-[15px]",
  small: "min-h-9 px-3 text-sm",
};

export const buttonClass = (kind: Kind = "main", size: Size = "large") =>
  `inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-lg font-medium whitespace-nowrap transition disabled:cursor-default disabled:opacity-50 ${kinds[kind]} ${sizes[size]}`;

/** For a button with aria-disabled. It keeps focus, which a disabled one loses. */
export const dimmed = "aria-disabled:cursor-default aria-disabled:opacity-50";

/** Makes a small button big enough for a finger on a phone. */
export const touch = "min-h-11 lg:min-h-9";

export function LinkButton({ href, kind, size, children }: { href: string; kind?: Kind; size?: Size; children: ReactNode }) {
  return <a href={href} className={buttonClass(kind, size)}>{children}</a>;
}

export function Button({ kind, size = "small", className = "", type = "button", ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { kind?: Kind; size?: Size }) {
  return <button type={type} className={`${buttonClass(kind, size)} ${className}`} {...rest} />;
}
