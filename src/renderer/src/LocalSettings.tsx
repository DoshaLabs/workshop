import { useRef, useState } from 'react'
import { LOCAL_MODELS, LOCAL_PROMPT, cleanLocalPrompts, type LocalPrompts } from '@shared/cli'

export function LocalSettings({ prefs, cwd }: { prefs?: LocalPrompts; cwd?: string }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [draft, setDraft] = useState(() => cleanLocalPrompts(prefs))
  const [model, setModel] = useState('')
  const [folder, setFolder] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const folders = [...new Set([folder, ...Object.keys(draft.folders)])].filter(Boolean)
  const inherited = draft.default?.trim() ? draft.default : LOCAL_PROMPT
  const prompt = model ? draft.models[model] ?? inherited : draft.default ?? LOCAL_PROMPT

  async function save() {
    setSaving(true)
    try {
      await window.core.setSettings({ localPrompts: cleanLocalPrompts(draft) })
      dialog.current?.close()
    } catch {
      setError('Could not save local prompts. Try again.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <button className="ghost small" title="Local model settings" onClick={() => {
        setDraft(cleanLocalPrompts(prefs))
        setFolder(cwd ?? Object.keys(prefs?.folders ?? {})[0] ?? '')
        setModel('')
        setError('')
        dialog.current?.showModal()
      }}>Local</button>
      <dialog className="local-settings" ref={dialog} aria-label="Local model settings">
        <h2>Local model settings</h2>
        <p>Changes apply when a new Local session starts.</p>
        <div>
          <select aria-label="System prompt" value={model} onChange={e => setModel(e.target.value)}>
            <option value="">Default system prompt</option>
            {LOCAL_MODELS.map(m => <option key={m.id} value={m.id}>{m.label} · {draft.models[m.id]?.trim() ? 'Custom' : 'Default'}</option>)}
          </select>
          <button className="ghost" onClick={() => {
            const models = { ...draft.models }
            delete models[model]
            setDraft(model ? { ...draft, models } : { ...draft, default: undefined })
          }}>{model ? 'Use default' : 'Restore built-in'}</button>
        </div>
        <textarea aria-label="Prompt text" rows={10} value={prompt} onChange={e => setDraft(model
          ? { ...draft, models: { ...draft.models, [model]: e.target.value } }
          : { ...draft, default: e.target.value })} />
        <h3>Short project instructions</h3>
        <p>Notes replace automatic AGENTS.md loading for this exact folder on every model. Clear the notes to restore normal loading (64 KiB).</p>
        <div>
          <select aria-label="Project folder" value={folder} onChange={e => setFolder(e.target.value)}>
            {!folder && <option value="">No folder selected</option>}
            {folders.map(path => <option key={path}>{path}</option>)}
          </select>
          <button className="ghost" onClick={async () => {
            const path = await window.core.pickFolder(folder || undefined)
            if (path) setFolder(path)
          }}>Choose folder…</button>
        </div>
        <textarea aria-label="Project instructions" disabled={!folder} rows={5} value={draft.folders[folder] ?? ''}
          placeholder="Add essential project rules and test commands here."
          onChange={e => setDraft({ ...draft, folders: { ...draft.folders, [folder]: e.target.value } })} />
        {error && <p role="alert">{error}</p>}
        <div>
          <button className="ghost" onClick={() => dialog.current?.close()}>Cancel</button>
          <button disabled={saving} onClick={() => void save()}>Save</button>
        </div>
      </dialog>
    </>
  )
}
