import React from 'react'

let smokeLocation = new URL('http://smoke/admin')

export function setSmokeLocation(path) {
  smokeLocation = new URL(path, 'http://smoke')
}

export function Link({ to, children, ...props }) {
  return React.createElement('a', { href: typeof to === 'string' ? to : '#', ...props }, children)
}

export function useLocation() {
  return { pathname: smokeLocation.pathname, search: smokeLocation.search, hash: smokeLocation.hash }
}

export function useNavigate() {
  return () => {}
}

export function useSearchParams() {
  return [new URLSearchParams(smokeLocation.search), () => {}]
}