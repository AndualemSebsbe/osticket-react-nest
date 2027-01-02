import * as React from 'react'

import { cn } from '../../lib/utils'

function Label({ className, ...props }: React.ComponentProps<'label'>) {
  return (
    <label
      data-slot="label"
      className={cn(
        'flex items-center gap-1 text-xs font-semibold leading-none text-ink-700 select-none peer-disabled:cursor-not-allowed peer-disabled:opacity-50 dark:text-slate-300',
        className,
      )}
      {...props}
    />
  )
}

export { Label }
