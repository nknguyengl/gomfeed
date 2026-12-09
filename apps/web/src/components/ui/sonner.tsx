"use client"

import { Toaster as Sonner, type ToasterProps } from "sonner"

/**
 * The DS toast: one inverse pill at the bottom right that confirms a finished action, text only,
 * gone after 2.6s. A newer toast replaces the one on screen. Errors that need action are not toasts.
 * Its place and its slide from the right live in theme.css, where they can beat sonner's own rules.
 */
const Toaster = ({ ...props }: ToasterProps) => {
  return (
    <Sonner
      className="toaster group"
      duration={2600}
      visibleToasts={1}
      offset={20}
      mobileOffset={20}
      gap={0}
      toastOptions={{
        unstyled: true,
        classNames: {
          toast:
            "cn-toast rounded-lg bg-foreground px-3.5 py-2.5 text-sm font-medium text-card shadow-elevated",
        },
      }}
      {...props}
    />
  )
}

export { Toaster }
