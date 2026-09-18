interface LogoMarkProps {
  size?: number
  className?: string
}

export function LogoMark({ size = 36, className }: LogoMarkProps) {
  return (
    <img
      width={size}
      height={size}
      src="/foxpro-mark.svg"
      alt="FoxPro"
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

export function Logo({ size = 32, textSize = 'text-sm', className, collapsed, tone = 'dark' }: LogoProps) {
  return (
    <div className={`flex items-center gap-2.5 ${className ?? ''}`}>
      <LogoMark size={size} />
      {!collapsed && (
        <span className={`font-semibold tracking-tight ${tone === 'light' ? 'text-white' : 'text-[#17324D]'} ${textSize}`}>
          FoxPro
        </span>
      )}
    </div>
  )
}
