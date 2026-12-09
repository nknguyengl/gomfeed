import * as React from "react"

/** The design system's navigation breakpoint (901px); theme.css uses the same value for `md`. */
export const MOBILE_BREAKPOINT = "56.3125rem"

const QUERY = `(width < ${MOBILE_BREAKPOINT})`

export function useIsMobile() {
  const [isMobile, setIsMobile] = React.useState<boolean | undefined>(undefined)

  React.useEffect(() => {
    const mql = window.matchMedia(QUERY)
    const onChange = () => {
      setIsMobile(mql.matches)
    }
    mql.addEventListener("change", onChange)
    setIsMobile(mql.matches)
    return () => mql.removeEventListener("change", onChange)
  }, [])

  return !!isMobile
}
