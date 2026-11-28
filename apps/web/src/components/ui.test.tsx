import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { Badge, fmt } from './ui'

describe('data provenance badges', () => {
  it('labels every number kind explicitly', () => {
    render(
      <div>
        <Badge kind="measured" />
        <Badge kind="derived" />
        <Badge kind="simulated" />
      </div>,
    )
    expect(screen.getByText(/measured/i)).toBeInTheDocument()
    expect(screen.getByText(/derived/i)).toBeInTheDocument()
    expect(screen.getByText(/simulated/i)).toBeInTheDocument()
  })

  it('formats missing values as unavailable rather than zero', () => {
    expect(fmt(null)).toBe('n/a')
    expect(fmt(undefined)).toBe('n/a')
    expect(fmt(Number.NaN)).toBe('n/a')
    expect(fmt(1234.567, 1)).toBe('1,234.6')
  })
})
