import * as React from 'react'
import { ui } from './styles.ts'

type ButtonProps = React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: keyof typeof ui.buttons
}

/** A button. `variant` is `primary` (default), `secondary`, or `ghost`. Other props go to `<button>`. */
export function Button({ variant = 'primary', className = '', ...rest }: ButtonProps) {
  return <button className={`${ui.button} ${ui.buttons[variant]} ${className}`} {...rest} />
}
