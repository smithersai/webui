import * as React from 'react'

type CardProps = React.HTMLAttributes<HTMLDivElement>

/** A bordered, padded container. Props go to the underlying `<div>`. */
export function Card({ className = '', ...rest }: CardProps) {
  return (
    <div
      className={`rounded-lg border border-slate-200 bg-white p-6 shadow-sm ${className}`}
      {...rest}
    />
  )
}
