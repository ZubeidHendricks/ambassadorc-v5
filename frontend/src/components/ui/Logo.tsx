interface LogoMarkProps {
  size?: number
  className?: string
  tone?: 'light' | 'dark'
}

export function LogoMark({ size = 36, className }: LogoMarkProps) {
  return (
    <img
      width={size}
      height={size}
      src="/cortex/mark.png"
      alt="Cortex"
      className={`shrink-0 object-contain ${className ?? ''}`}
    />
  )
}

interface LogoProps {
  size?: number
  textSize?: string
  className?: string
  collapsed?: boolean
  tone?: 'light' | 'dark'
}

export function Logo({ size = 32, className, collapsed, tone = 'dark' }: LogoProps) {
  return (
    <div role="img" aria-label="Cortex" className={`inline-flex shrink-0 items-center ${className ?? ''}`}>
      {collapsed ? <LogoMark size={size} tone={tone} /> : (
        <img src={tone === 'light' ? '/cortex/logo-light.png' : '/cortex/logo.png'} alt="" aria-hidden="true" width={size * 4} height={size}
          style={{ width: size * 4 + 12, height: size + 12 }}
          className="object-contain" />
      )}
    </div>
  )
}
