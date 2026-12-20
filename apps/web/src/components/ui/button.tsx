// shadcn/ui Button, copied as source and changed to the theme tokens of `src/theme/tokens.ts`.
// T-046 (spec § 6.2 "Icons"): `IconButton`, a button that shows only a Lucide icon. Its label is
// both its accessible name and its tooltip, so an icon-only button never lacks either.
import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import type { LucideIcon } from 'lucide-react';
import type { ButtonHTMLAttributes } from 'react';
import { cn } from '../../lib/utils.ts';

export const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent disabled:pointer-events-none disabled:opacity-50',
  {
    variants: {
      variant: {
        primary: 'bg-accent text-on-accent font-semibold',
        secondary: 'border border-line bg-surface text-fg hover:bg-surface-2',
        ghost: 'text-fg hover:bg-surface-2',
      },
      size: {
        default: 'min-h-9 px-3.5 text-sm',
        sm: 'min-h-7 px-2 text-[13px]',
        // T-046: a square button with one icon, as tall as `sm`.
        icon: 'h-7 w-7 flex-none p-0',
      },
    },
    defaultVariants: { variant: 'secondary', size: 'default' },
  },
);

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

export function Button({ className, variant, size, asChild = false, type, ...props }: ButtonProps) {
  const Comp = asChild ? Slot : 'button';
  return (
    <Comp
      className={cn(buttonVariants({ variant, size }), className)}
      {...(asChild ? {} : { type: type ?? 'button' })}
      {...props}
    />
  );
}

export interface IconButtonProps extends Omit<ButtonProps, 'children' | 'aria-label' | 'title' | 'size' | 'asChild'> {
  /** The accessible name and the tooltip, in the UI language. */
  label: string;
  icon: LucideIcon;
  /** The size of the drawn icon in pixels. */
  iconSize?: number;
}

/** A button that shows only an icon (spec § 6.2): `label` is its accessible name and its tooltip. */
export function IconButton({ label, icon: Icon, iconSize = 16, variant = 'ghost', ...props }: IconButtonProps) {
  return (
    <Button size="icon" variant={variant} aria-label={label} title={label} {...props}>
      <Icon aria-hidden="true" size={iconSize} />
    </Button>
  );
}
