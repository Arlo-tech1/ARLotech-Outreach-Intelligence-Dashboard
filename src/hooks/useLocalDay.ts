import { useEffect, useState } from 'react'

/** Keep the calendar and chart aligned if a session spans midnight. */
export function useLocalDay() {
  const [day, setDay] = useState(() => new Date())
  useEffect(() => {
    const timer = window.setInterval(() => {
      const now = new Date()
      setDay(prev => prev.toDateString() === now.toDateString() ? prev : now)
    }, 60_000)
    return () => window.clearInterval(timer)
  }, [])
  return day
}
