// Statistics for every page, with no cookies: visits (Vercel) and time spent active (pageTime.js).
import { useEffect } from 'react'
import { Analytics } from '@vercel/analytics/react'
import { nameVercelPage, trackPageTime } from '../../utils/pageTime'

export default function SiteAnalytics({ page }) {
  useEffect(() => trackPageTime(page), [page])
  return <Analytics beforeSend={nameVercelPage} />
}
