import * as RadixTabs from '@radix-ui/react-tabs'
import type { ComponentProps } from 'react'
import { cn } from '@/lib/utils'

export const tabListClassName =
  'flex min-w-0 flex-wrap gap-1 rounded-xl border bg-gray-100 p-1'

export function tabTriggerClassName(active: boolean) {
  return cn(
    'flex min-h-11 min-w-0 flex-1 basis-[calc(50%-0.25rem)] items-center justify-center gap-2 rounded-lg px-3 py-2 text-sm font-medium text-gray-600 transition-colors hover:text-gray-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-1 disabled:pointer-events-none disabled:opacity-50 data-[state=active]:bg-white data-[state=active]:text-primary data-[state=active]:shadow-sm sm:basis-0',
    active && 'bg-white text-primary shadow-sm'
  )
}

export const Tabs = RadixTabs.Root
export function TabsList({ className, ...props }: ComponentProps<typeof RadixTabs.List>) {
  return <RadixTabs.List className={cn(tabListClassName, className)} {...props} />
}
export function TabsTrigger({ className, ...props }: ComponentProps<typeof RadixTabs.Trigger>) {
  return <RadixTabs.Trigger className={cn(tabTriggerClassName(false), className)} {...props} />
}
export const TabsContent = RadixTabs.Content