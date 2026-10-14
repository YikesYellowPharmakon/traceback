// Civil dates only: these helpers do not implement statutory deadline rules.
function parseDay(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const date = new Date(`${value}T00:00:00Z`)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? date : null
}

export function localDay(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

export function addCalendarMonths(value: string, months: number): string | null {
  const date = parseDay(value)
  if (!date) return null
  const day = date.getUTCDate()
  date.setUTCDate(1)
  date.setUTCMonth(date.getUTCMonth() + months)
  const end = new Date(date)
  end.setUTCMonth(end.getUTCMonth() + 1)
  end.setUTCDate(0)
  date.setUTCDate(Math.min(day, end.getUTCDate()))
  return date.toISOString().slice(0, 10)
}

export function calendarDayDiff(from: string, to: string): number {
  const first = parseDay(from), last = parseDay(to)
  if (!first || !last) throw new Error('Invalid calendar date')
  return (last.getTime() - first.getTime()) / 86_400_000
}
