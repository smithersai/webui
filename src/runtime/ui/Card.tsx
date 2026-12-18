import * as React from 'react'
import { ui } from './styles.ts'

type CardProps = React.HTMLAttributes<HTMLDivElement>

/** A bordered, padded container. Props go to the underlying `<div>`. */
export function Card({ className = '', ...rest }: CardProps) {
  return <div className={`${ui.card} ${className}`} {...rest} />
}
