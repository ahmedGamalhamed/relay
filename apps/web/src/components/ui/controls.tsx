import type { InputHTMLAttributes, ReactNode, SelectHTMLAttributes, TextareaHTMLAttributes } from "react";

// 16px text on phones, or iOS zooms in when a field gets focus.
const box = "w-full rounded-lg border border-line bg-bg text-base text-fg placeholder:text-faint sm:text-sm";

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="grid gap-1.5 text-sm text-muted">{label}{children}</label>;
}

export function Input({ className = "", ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={`${box} min-h-10 px-3 ${className}`} {...rest} />;
}

export function Textarea({ className = "", ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={`${box} min-h-24 resize-y px-3 py-2.5 leading-relaxed ${className}`} {...rest} />;
}

export function Select({ className = "", ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select className={`${box} min-h-9 cursor-pointer px-2.5 ${className}`} {...rest} />;
}
