interface LogoMarkProps {
  size?: number
  className?: string
  tone?: 'light' | 'dark'
}

export function LogoMark({ size = 36, className, tone = 'dark' }: LogoMarkProps) {
  return (
    <img
      width={size}
      height={size}
      src="/foxpro-face.png"
      alt="FoxPro"
      className={`shrink-0 object-contain ${tone === 'light' ? 'invert' : ''} ${className ?? ''}`}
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

export function Logo({ size = 32, textSize = 'text-sm', className, collapsed, tone = 'dark' }: LogoProps) {
  return (
    <div role="img" aria-label="FoxPro" className={`inline-flex shrink-0 items-center ${className ?? ''}`}>
      {collapsed ? <LogoMark size={size} tone={tone} /> : (
        <span aria-hidden="true" className={`inline-flex items-center font-bold tracking-tight ${tone === 'light' ? 'text-white' : 'text-black'} ${textSize}`}>
          F<img src="/foxpro-face.png" alt="" className={`mx-[0.03em] inline-block h-[1.35em] w-[1.35em] shrink-0 object-contain ${tone === 'light' ? 'invert' : ''}`} />XPro
        </span>
      )}
    </div>
  )
}
