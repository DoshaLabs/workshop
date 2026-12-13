// Desktop Foxtrot's settings, in the Mascot setup screen (main/fox.ts does the rest): on or off,
// and the sites he guards in Safari.

import { useEffect, useState } from 'react'
import { siteOf, type FoxPrefs, type FoxStatus } from '@shared/fox'

type FoxState = { prefs: FoxPrefs; status: FoxStatus }

export function DesktopFox() {
  const [s, setS] = useState<FoxState | null>(null)
  const [sites, setSites] = useState('')

  useEffect(() => {
    void window.core.fox().then((v) => {
      setS(v)
      setSites(v.prefs.sites.join(', '))
    })
    return window.core.onFox(setS)
  }, [])

  if (!s) return null
  const save = async (p: Partial<FoxPrefs>): Promise<void> => {
    const v = await window.core.setFox({ ...s.prefs, ...p })
    setS(v)
    setSites(v.prefs.sites.join(', '))
  }
  const saveSites = (): void => {
    const list = sites
      .split(/[\s,]+/)
      .map(siteOf)
      .filter((x): x is string => !!x)
    if (list.join(',') !== s.prefs.sites.join(',')) void save({ sites: list })
    else setSites(s.prefs.sites.join(', '))
  }
  const minute = s.prefs.limitS === 60 ? 'a minute' : `${Math.round(s.prefs.limitS / 60)} minutes`

  return (
    <div className="mascot-reco desktop-fox">
      <label className="row">
        <input type="checkbox" checked={s.prefs.on} disabled={s.status.noPack && !s.prefs.on} onChange={(e) => void save({ on: e.target.checked })} />
        <strong>On your desktop: he sits in the bottom-left corner of the screen</strong>
      </label>
      {s.status.noPack && <p className="muted">Add a sprite sheet below first: the Knot stays in workshop.</p>}
      <p className="muted">He sleeps while you are away, and a click on him brings workshop to the front.</p>
      <label className="desktop-fox-sites">
        <span>Sites he guards in Safari</span>
        <input
          value={sites}
          placeholder="reddit.com, x.com"
          spellCheck={false}
          onChange={(e) => setSites(e.target.value)}
          onBlur={saveSites}
          onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()}
        />
      </label>
      <p className="muted">
        After {minute} in a row on one of them (it starts over after an hour away), he runs over to Safari and warns you. Leave the site, or click him for five more minutes once an hour; otherwise he jumps up and closes
        the tab.
      </p>
      {s.status.safariDenied && (
        <p className="error">macOS is not letting workshop see Safari. Turn workshop on under Safari in System Settings → Privacy &amp; Security → Automation.</p>
      )}
    </div>
  )
}
