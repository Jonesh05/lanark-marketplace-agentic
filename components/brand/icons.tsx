import type { SVGProps } from "react"

type IconProps = SVGProps<SVGSVGElement>

function Mark({ children, ...props }: IconProps) {
  return <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" {...props}>{children}</svg>
}

export function SearchIcon(props: IconProps) {
  return <Mark {...props}><circle cx="10.5" cy="10.5" r="6.5" /><path d="m15.5 15.5 5 5" /></Mark>
}

export function LocationIcon(props: IconProps) {
  return <Mark {...props}><path d="M12 21c3-3.3 7-7.7 7-12a7 7 0 0 0-14 0c0 4.3 4 8.7 7 12Z" /><circle cx="12" cy="9" r="2.5" /></Mark>
}

export function ChevronDownIcon(props: IconProps) {
  return <Mark {...props}><path d="m6 9 6 6 6-6" /></Mark>
}

export function CloseIcon(props: IconProps) {
  return <Mark {...props}><path d="m6 6 12 12M18 6 6 18" /></Mark>
}

export function BackIcon(props: IconProps) {
  return <Mark {...props}><path d="m10 5-7 7 7 7M3 12h18" /></Mark>
}

export function ArrowUpRightIcon(props: IconProps) {
  return <Mark {...props}><path d="M6 18 18 6M6 6h12v12" /></Mark>
}

export function ChatIcon(props: IconProps) {
  return <Mark {...props}><path d="M4 4h16v12H9l-5 4V4Z" /><path d="M8 8h8M8 12h5" /></Mark>
}

export function ShopIcon(props: IconProps) {
  return <Mark {...props}><path d="M4 10h16l-2-6H6l-2 6ZM5 10v10h14V10M9 20v-6h6v6M8 4l-1 6M16 4l1 6" /></Mark>
}
