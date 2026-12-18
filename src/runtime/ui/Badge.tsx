import * as React from 'react'
import { ui } from './styles.ts'

type BadgeProps = React.HTMLAttributes<HTMLSpanElement> & {
  variant?: keyof typeof ui.badges
}

/** A small status pill. `variant` picks the color: `info`, `success`, `warn`, `error`, or `neutral` (default). */
export function Badge({ variant = 'neutral', className = '', ...rest }: BadgeProps) {
  return <span className={`${ui.badge} ${ui.badges[variant]} ${className}`} {...rest} />
}
