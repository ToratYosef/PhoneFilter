import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

export const buttonVariants = cva(
  "inline-flex min-h-10 items-center justify-center gap-2 whitespace-nowrap rounded-md px-4 py-2 text-sm font-medium transition focus-ring disabled:pointer-events-none disabled:opacity-50",
  {
    variants: {
      variant: {
        default:
          "bg-slate-950 text-white shadow-soft hover:bg-slate-800 active:translate-y-px",
        secondary:
          "border border-white/60 bg-white/62 text-slate-800 shadow-sm hover:bg-white/80",
        ghost: "text-slate-700 hover:bg-white/52",
        destructive:
          "bg-rose-600 text-white shadow-soft hover:bg-rose-700 active:translate-y-px",
        success:
          "bg-emerald-600 text-white shadow-soft hover:bg-emerald-700 active:translate-y-px",
      },
      size: {
        default: "h-10",
        sm: "h-9 px-3 text-xs",
        icon: "h-10 w-10 px-0",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {}

export function Button({ className, variant, size, ...props }: ButtonProps) {
  return (
    <button className={cn(buttonVariants({ variant, size, className }))} {...props} />
  );
}
