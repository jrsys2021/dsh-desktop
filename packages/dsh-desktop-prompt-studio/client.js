window.__ModuleLoader__.load({
  id: 'dsh-desktop-prompt-studio',
  factory: (require) => {
    const module = { exports: {} }
    const exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    const React = require('react')
    const { useCallback, useEffect, useRef, useState } = React
    const { Button } = require('@deepseek-ai/dsh-client-ui-primitives')

    const NS = 'desktop-prompt-studio'
    const API = '/api/desktop-prompt-studio'
    const STYLE_ID = 'dsh-desktop-prompt-studio-style'

    const TABS = [
      { id: 'prompt', label: 'tabsPrompt' },
      { id: 'identity', label: 'tabsIdentity' },
      { id: 'policy', label: 'tabsPolicy' },
      { id: 'tool', label: 'tabsTool' },
      { id: 'context', label: 'tabsContext' },
      { id: 'message', label: 'tabsMessage' },
      { id: 'agent', label: 'tabsAgent' }
    ]

    // Owners are derived from the section name prefix: the assembly does not
    // expose which plugin registered a contribution. Injected messages carry
    // their producer in `source.kind`, which the host uses as the owner.
    const OWNERS = {
      'system-prompt': 'ownerSystemPrompt',
      persona: 'ownerPersona',
      preset: 'ownerPreset',
      mcp: 'ownerMcp',
      'skill-catalog': 'ownerSkillCatalog',
      'skill-invocation': 'ownerSkillInvocation',
      'agent-instructions': 'ownerAgentInstructions',
      goal: 'ownerGoal',
      'plan-mode': 'ownerPlanMode',
      'repeat-tool-reminder': 'ownerRepeatToolReminder',
      'time-context': 'ownerTimeContext',
      'working-directory': 'ownerWorkingDirectory',
      'runtime-context': 'ownerRuntimeContext'
    }

    const STYLE = `
      .dshPsRoot{display:flex;flex-direction:column;gap:16px;min-height:0}
      .dshPsIntro{margin:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary)}
      .dshPsNote{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
      .dshPsTabs{display:flex;flex-wrap:wrap;gap:4px;border-bottom:1px solid var(--dsw-alias-border-secondary);padding-bottom:8px}
      .dshPsTab{appearance:none;border:1px solid transparent;background:transparent;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:18px;padding:5px 12px;border-radius:999px;cursor:pointer}
      .dshPsTab:hover{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
      .dshPsTab:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
      .dshPsTab[aria-selected=true]{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-border-secondary)}
      .dshPsList{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:8px}
      .dshPsRow{display:flex;flex-direction:column;gap:10px;border:1px solid var(--dsw-alias-border-secondary);border-radius:10px;padding:10px 12px;background:var(--dsw-alias-bg-layer-1)}
      .dshPsRowHead{display:flex;align-items:center;gap:8px;min-width:0}
      .dshPsSwitch{appearance:none;flex:none;width:34px;height:20px;border-radius:999px;border:1px solid var(--dsw-alias-border-secondary);background:var(--dsw-alias-bg-layer-2);position:relative;cursor:pointer;padding:0}
      .dshPsSwitch::after{content:'';position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:var(--dsw-alias-label-tertiary);transition:transform .15s ease,background .15s ease}
      .dshPsSwitch[aria-checked=true]{background:var(--dsw-alias-bg-brand,var(--dsw-alias-bg-layer-2));border-color:var(--dsw-alias-border-brand,var(--dsw-alias-border-secondary))}
      .dshPsSwitch[aria-checked=true]::after{transform:translateX(14px);background:var(--dsw-alias-label-brand,var(--dsw-alias-label-primary))}
      .dshPsSwitch:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
      .dshPsSwitch:disabled{opacity:.5;cursor:default}
      .dshPsRow[data-enabled=false] .dshPsPreview{opacity:.6}
      .dshPsChipOff{background:transparent;border:1px dashed var(--dsw-alias-border-secondary);color:var(--dsw-alias-label-tertiary)}
      .dshPsToggle{appearance:none;border:0;background:transparent;padding:0;margin:0;font:inherit;color:inherit;text-align:left;cursor:pointer;display:flex;align-items:center;gap:8px;min-width:0;flex:1;border-radius:6px}
      .dshPsToggle:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
      .dshPsName{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;line-height:18px;color:var(--dsw-alias-label-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .dshPsChip{flex:none;font-size:11px;line-height:16px;padding:1px 7px;border-radius:999px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-tertiary);white-space:nowrap}
      .dshPsChipOn{background:var(--dsw-alias-bg-brand,var(--dsw-alias-bg-layer-2));color:var(--dsw-alias-label-brand,var(--dsw-alias-label-primary))}
      .dshPsPreview{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);overflow:hidden;text-overflow:ellipsis;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;word-break:break-word}
      .dshPsEditor{display:flex;flex-direction:column;gap:8px;border-top:1px solid var(--dsw-alias-border-secondary);padding-top:10px}
      .dshPsTextarea{box-sizing:border-box;width:100%;min-height:200px;resize:vertical;border:1px solid var(--dsw-alias-border-secondary);border-radius:8px;background:var(--dsw-alias-bg-base,var(--dsw-alias-bg-layer-1));color:var(--dsw-alias-label-primary);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;line-height:18px;padding:10px}
      .dshPsTextarea:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
      .dshPsActions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
      .dshPsSpacer{flex:1}
      .dshPsStatus{margin:0;font-size:12px;line-height:18px}
      .dshPsError{color:var(--dsw-alias-label-error,var(--dsw-alias-label-primary))}
      .dshPsOk{color:var(--dsw-alias-label-success,var(--dsw-alias-label-secondary))}
      .dshPsCard{border:1px solid var(--dsw-alias-border-secondary);border-radius:10px;padding:12px 14px;background:var(--dsw-alias-bg-layer-1);display:flex;flex-direction:column;gap:6px}
      .dshPsCardTitle{display:flex;align-items:center;gap:8px}
      .dshPsCardName{font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary);line-height:20px}
      .dshPsCardBody{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);white-space:pre-wrap;word-break:break-word}
      .dshPsPre{margin:0;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);white-space:pre-wrap;word-break:break-word;max-height:420px;overflow:auto;border:1px solid var(--dsw-alias-border-secondary);border-radius:8px;background:var(--dsw-alias-bg-base,var(--dsw-alias-bg-layer-1));padding:10px}
      .dshPsTool{display:flex;flex-direction:column;gap:6px}
      .dshPsTool+.dshPsTool{border-top:1px solid var(--dsw-alias-border-secondary);padding-top:10px}
      .dshPsDetails{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
      .dshPsDetails summary{cursor:pointer}
      .dshPsDetails .dshPsPre{margin-top:6px}
      @media (prefers-reduced-motion:reduce){.dshPsTab{transition:none}}
    `

    function installStyles() {
      if (document.getElementById(STYLE_ID)) return
      const style = document.createElement('style')
      style.id = STYLE_ID
      style.dataset.plugin = 'dsh-desktop-prompt-studio'
      style.textContent = STYLE
      document.head.appendChild(style)
    }

    async function readInventory() {
      const response = await fetch(`${API}/inventory`, { credentials: 'same-origin', cache: 'no-store' })
      if (!response.ok) throw new Error(`inventory failed with ${response.status}`)
      return await response.json()
    }

    async function writeRule(target, name, payload) {
      const response = await fetch(`${API}/rule`, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ target, name, ...payload })
      })
      if (!response.ok) {
        const body = await response.json().catch(() => ({}))
        throw new Error(typeof body.error === 'string' ? body.error : `save failed with ${response.status}`)
      }
      return await response.json()
    }

    function tabOfKind(kind) {
      if (kind === 'identity') return 'identity'
      if (kind === 'tool' || kind === 'mcp') return 'tool'
      return 'policy'
    }

    function itemsFor(data, tab) {
      if (data === null) return []
      if (tab === 'message') {
        return (data.messages ?? []).map((message) => {
          const ruleKey = message.key ?? message.name
          return {
            key: `message:${ruleKey}`,
            kind: 'message',
            name: message.name,
            ruleKey,
            owner: message.kind,
            scopeLabel: message.scopeLabel ?? null,
            scope: message.scope ?? null,
            text: message.text,
            overridden: message.overridden === true,
            enabled: message.enabled !== false
          }
        })
      }
      if (tab === 'tool') {
        return data.tools.map((tool) => ({
          key: `tool:${tool.name}`,
          kind: 'tool',
          name: tool.name,
          owner: 'preset',
          text: tool.description,
          overridden: tool.overridden === true,
          enabled: tool.enabled !== false
        }))
      }
      if (tab === 'context') {
        return data.contexts.map((context) => ({
          key: `context:${context.name}`,
          kind: 'context',
          name: context.name,
          owner: null,
          text: context.text,
          overridden: context.overridden === true,
          enabled: context.enabled !== false
        }))
      }
      return data.sections
        .filter((section) => tabOfKind(section.kind) === tab)
        .map((section) => ({
          key: `section:${section.name}`,
          kind: 'section',
          name: section.name,
          owner: section.owner,
          text: section.text,
          overridden: section.overridden === true,
          enabled: section.enabled !== false
        }))
    }

    function firstLine(text) {
      const trimmed = typeof text === 'string' ? text.trim() : ''
      if (trimmed.length === 0) return ''
      const line = trimmed.split('\n')[0]
      return line.length > 160 ? `${line.slice(0, 160)}…` : line
    }

    function PromptStudio(props) {
      const { t } = props
      const [data, setData] = useState(null)
      const [loading, setLoading] = useState(true)
      const [error, setError] = useState(false)
      const [tab, setTab] = useState('prompt')
      const [editing, setEditing] = useState(null)
      const [draft, setDraft] = useState('')
      const [saving, setSaving] = useState(false)
      const [busyKey, setBusyKey] = useState(null)
      const [notice, setNotice] = useState(null)
      const [reloadToken, setReloadToken] = useState(0)
      const textareaRef = useRef(null)

      useEffect(() => {
        let cancelled = false
        setLoading(true)
        setError(false)
        readInventory()
          .then((value) => {
            if (cancelled) return
            setData(value)
            setLoading(false)
          })
          .catch(() => {
            if (cancelled) return
            setError(true)
            setLoading(false)
          })
        return () => { cancelled = true }
      }, [reloadToken])

      useEffect(() => {
        if (editing !== null && textareaRef.current !== null) textareaRef.current.focus()
      }, [editing])

      const startEdit = useCallback((item) => {
        setEditing({ kind: item.kind, name: item.ruleKey ?? item.name })
        setDraft(item.text)
        setNotice(null)
      }, [])

      const cancelEdit = useCallback(() => {
        setEditing(null)
        setDraft('')
      }, [])

      const save = useCallback(async () => {
        if (editing === null || saving) return
        setSaving(true)
        setNotice(null)
        try {
          await writeRule(editing.kind, editing.name, { rule: { text: draft } })
          setSaving(false)
          setEditing(null)
          setNotice({ ok: true })
          setReloadToken((value) => value + 1)
        } catch (failure) {
          setSaving(false)
          setNotice({ ok: false, message: failure instanceof Error ? failure.message : '' })
        }
      }, [draft, editing, saving])

      const reset = useCallback(async () => {
        if (editing === null || saving) return
        setSaving(true)
        setNotice(null)
        try {
          await writeRule(editing.kind, editing.name, { rule: null })
          setSaving(false)
          setEditing(null)
          setNotice({ ok: true, reset: true })
          setReloadToken((value) => value + 1)
        } catch (failure) {
          setSaving(false)
          setNotice({ ok: false, message: failure instanceof Error ? failure.message : '' })
        }
      }, [editing, saving])

      // The switch owns only the `enabled` flag, so a saved text override
      // survives switching an entry off and back on.
      const toggle = useCallback(async (item) => {
        if (busyKey !== null) return
        setBusyKey(item.key)
        setNotice(null)
        try {
          await writeRule(item.kind, item.ruleKey ?? item.name, { enabled: !item.enabled })
          setBusyKey(null)
          setNotice({ ok: true, toggled: !item.enabled })
          setReloadToken((value) => value + 1)
        } catch (failure) {
          setBusyKey(null)
          setNotice({ ok: false, message: failure instanceof Error ? failure.message : '' })
        }
      }, [busyKey])

      const items = itemsFor(data, tab)
      const ready = data !== null && data.ready === true
      const serverError = data !== null && typeof data.error === 'string' && data.error.length > 0 ? data.error : null
      const toggleNotice = notice !== null && notice.ok === true && typeof notice.toggled === 'boolean'
        ? React.createElement(
            'p',
            { className: 'dshPsStatus dshPsOk', role: 'status' },
            t(notice.toggled ? 'enabledDone' : 'disabledDone')
          )
        : null
      const toggleError = notice !== null && notice.ok === false && editing === null
        ? React.createElement('p', { className: 'dshPsStatus dshPsError', role: 'alert' }, `${t('saveFailed')} ${notice.message ?? ''}`.trim())
        : null

      const tabs = TABS.map((entry) => React.createElement('button', {
        key: entry.id,
        type: 'button',
        role: 'tab',
        className: 'dshPsTab',
        'aria-selected': tab === entry.id,
        onClick: () => { setTab(entry.id); setEditing(null); setDraft('') }
      }, t(entry.label)))

      let body
      if (loading) {
        body = React.createElement('p', { className: 'dshPsNote' }, t('loading'))
      } else if (error) {
        body = React.createElement(
          'div',
          { className: 'dshPsActions' },
          React.createElement('p', { className: 'dshPsStatus dshPsError', role: 'alert' }, t('loadFailed')),
          React.createElement(Button, { variant: 'outline', onClick: () => setReloadToken((value) => value + 1) }, t('retry'))
        )
      } else if (!ready) {
        body = React.createElement('p', { className: 'dshPsNote' }, t('waitingForAssembly'))
      } else if (tab === 'prompt') {
        const preview = data.preview ?? null
        if (preview === null) {
          body = React.createElement('p', { className: 'dshPsNote' }, t('waitingForAssembly'))
        } else if (typeof preview.error === 'string' && preview.error.length > 0) {
          body = React.createElement('p', { className: 'dshPsStatus dshPsError', role: 'alert' }, `${t('previewFailed')} ${preview.error}`)
        } else {
          const tools = Array.isArray(preview.tools) ? preview.tools : []
          const messages = Array.isArray(preview.messages) ? preview.messages : []
          const empty = (text) => React.createElement('p', { className: 'dshPsNote' }, text)
          body = React.createElement(
            'div',
            { className: 'dshPsRoot' },
            React.createElement('p', { className: 'dshPsNote' }, t('previewHint')),
            React.createElement(
              'section',
              { className: 'dshPsCard' },
              React.createElement('div', { className: 'dshPsCardTitle' }, React.createElement('span', { className: 'dshPsCardName' }, t('previewSystem'))),
              preview.system ? React.createElement('pre', { className: 'dshPsPre' }, preview.system) : empty(t('previewEmpty'))
            ),
            React.createElement(
              'section',
              { className: 'dshPsCard' },
              React.createElement(
                'div',
                { className: 'dshPsCardTitle' },
                React.createElement('span', { className: 'dshPsCardName' }, t('previewTools')),
                React.createElement('span', { className: 'dshPsChip' }, String(tools.length))
              ),
              tools.length === 0
                ? empty(t('previewNoTools'))
                : tools.map((tool) => React.createElement(
                    'div',
                    { key: tool.name, className: 'dshPsTool' },
                    React.createElement('span', { className: 'dshPsName' }, tool.name),
                    tool.description ? React.createElement('pre', { className: 'dshPsPre' }, tool.description) : empty(t('previewEmpty')),
                    tool.parameters
                      ? React.createElement(
                          'details',
                          { className: 'dshPsDetails' },
                          React.createElement('summary', {}, t('previewParameters')),
                          React.createElement('pre', { className: 'dshPsPre' }, JSON.stringify(tool.parameters, null, 2))
                        )
                      : null
                  ))
            ),
            React.createElement(
              'section',
              { className: 'dshPsCard' },
              React.createElement('div', { className: 'dshPsCardTitle' }, React.createElement('span', { className: 'dshPsCardName' }, t('previewContext'))),
              preview.context ? React.createElement('pre', { className: 'dshPsPre' }, preview.context) : empty(t('previewEmpty'))
            ),
            React.createElement(
              'section',
              { className: 'dshPsCard' },
              React.createElement(
                'div',
                { className: 'dshPsCardTitle' },
                React.createElement('span', { className: 'dshPsCardName' }, t('previewMessages')),
                React.createElement('span', { className: 'dshPsChip' }, String(messages.length))
              ),
              messages.length === 0
                ? empty(t('previewNoMessages'))
                : messages.map((message, index) => React.createElement(
                    'div',
                    { key: `${message.name}-${index}`, className: 'dshPsTool' },
                    React.createElement(
                      'div',
                      { className: 'dshPsRowHead' },
                      React.createElement('span', { className: 'dshPsName' }, message.name),
                      message.kind && message.kind !== message.name
                        ? React.createElement('span', { className: 'dshPsChip' }, OWNERS[message.kind] !== undefined ? t(OWNERS[message.kind]) : message.kind)
                        : null,
                      message.scopeLabel ? React.createElement('span', { className: 'dshPsChip' }, message.scopeLabel) : null
                    ),
                    message.text ? React.createElement('pre', { className: 'dshPsPre' }, message.text) : empty(t('previewEmpty'))
                  ))
            )
          )
        }
      } else if (tab === 'agent') {
        const presets = Array.isArray(data.presets) ? data.presets : []
        body = presets.length === 0
          ? React.createElement('p', { className: 'dshPsNote' }, t('noPresets'))
          : React.createElement(
              'ul',
              { className: 'dshPsList' },
              presets.map((preset) => React.createElement(
                'li',
                { key: preset.id, className: 'dshPsCard' },
                React.createElement(
                  'div',
                  { className: 'dshPsCardTitle' },
                  React.createElement('span', { className: 'dshPsCardName' }, preset.name ?? preset.id),
                  preset.default ? React.createElement('span', { className: 'dshPsChip dshPsChipOn' }, t('presetDefault')) : null,
                  React.createElement('span', { className: 'dshPsChip' }, preset.id)
                ),
                preset.description ? React.createElement('p', { className: 'dshPsCardBody' }, preset.description) : null,
                preset.broken ? React.createElement('p', { className: 'dshPsCardBody dshPsError' }, preset.broken) : null
              ))
            )
        body = React.createElement(
          'div',
          { className: 'dshPsRoot' },
          React.createElement('p', { className: 'dshPsNote' }, t('presetsHint')),
          body
        )
      } else if (items.length === 0) {
        body = React.createElement('p', { className: 'dshPsNote' }, t(tab === 'message' ? 'emptyMessage' : 'empty'))
      } else {
        body = React.createElement(
          'ul',
          { className: 'dshPsList' },
          items.map((item) => {
            const open = editing !== null && editing.kind === item.kind && editing.name === (item.ruleKey ?? item.name)
            return React.createElement(
              'li',
              { key: item.key, className: 'dshPsRow', 'data-enabled': item.enabled ? 'true' : 'false' },
              React.createElement(
                'div',
                { className: 'dshPsRowHead' },
                React.createElement(
                  'button',
                  {
                    type: 'button',
                    className: 'dshPsToggle',
                    'aria-expanded': open,
                    onClick: () => (open ? cancelEdit() : startEdit(item))
                  },
                  React.createElement('span', { className: 'dshPsName' }, item.name),
                  item.owner !== null
                    ? React.createElement(
                      'span',
                      { className: 'dshPsChip' },
                      OWNERS[item.owner] !== undefined ? t(OWNERS[item.owner]) : item.owner
                    )
                    : null,
                  item.scopeLabel !== null && item.scopeLabel !== undefined
                    ? React.createElement(
                      'span',
                      { className: 'dshPsChip', title: item.scope ?? undefined },
                      item.scopeLabel
                    )
                    : null,
                  item.overridden ? React.createElement('span', { className: 'dshPsChip dshPsChipOn' }, t('overridden')) : null,
                  item.enabled ? null : React.createElement('span', { className: 'dshPsChip dshPsChipOff' }, t('disabledChip'))
                ),
                React.createElement('button', {
                  type: 'button',
                  role: 'switch',
                  className: 'dshPsSwitch',
                  'aria-checked': item.enabled,
                  'aria-label': `${item.enabled ? t('disable') : t('enable')} ${item.name}`,
                  disabled: busyKey !== null,
                  onClick: () => toggle(item)
                })
              ),
              open ? null : React.createElement('p', { className: 'dshPsPreview' }, firstLine(item.text)),
              open ? React.createElement(
                'div',
                { className: 'dshPsEditor' },
                React.createElement('textarea', {
                  ref: textareaRef,
                  className: 'dshPsTextarea',
                  value: draft,
                  spellCheck: false,
                  'aria-label': t('editorLabel'),
                  onChange: (event) => setDraft(event.target.value)
                }),
                notice === null ? null : React.createElement(
                  'p',
                  { className: `dshPsStatus ${notice.ok ? 'dshPsOk' : 'dshPsError'}`, role: notice.ok ? 'status' : 'alert' },
                  notice.ok ? (notice.reset ? t('resetDone') : t('saved')) : t('saveFailed')
                ),
                React.createElement(
                  'div',
                  { className: 'dshPsActions' },
                  React.createElement(Button, { variant: 'primary', disabled: saving, onClick: save }, saving ? t('saving') : t('save')),
                  React.createElement(Button, { variant: 'outline', disabled: saving, onClick: reset }, t('reset')),
                  React.createElement(Button, { variant: 'ghost', disabled: saving, onClick: cancelEdit }, t('cancel')),
                  React.createElement('span', { className: 'dshPsSpacer' })
                )
              ) : null
            )
          })
        )
      }

      return React.createElement(
        'div',
        { className: 'dshPsRoot' },
        React.createElement('p', { className: 'dshPsIntro' }, t('intro')),
        React.createElement('div', { className: 'dshPsTabs', role: 'tablist' }, tabs),
        serverError === null
          ? null
          : React.createElement('p', { className: 'dshPsStatus dshPsError', role: 'alert' }, `${t('inventoryError')} ${serverError}`),
        toggleNotice,
        toggleError,
        body,
        React.createElement('p', { className: 'dshPsNote' }, t('switchHint')),
        React.createElement('p', { className: 'dshPsNote' }, t('applyHint')),
        tab === 'message' ? React.createElement('p', { className: 'dshPsNote' }, t('messageHint')) : null,
        data !== null && data.agentId ? React.createElement('p', { className: 'dshPsNote' }, `${t('agentHint')} ${data.agentId}`) : null
      )
    }

    const zh = {
      nav: '提示词',
      intro: '列出当前 Agent 实际组装的提示词内容。选择一项即可编辑文本并保存；保存的是覆盖规则，不修改任何内置源码。',
      tabsPrompt: '完整提示词',
      tabsIdentity: '身份与人格',
      tabsPolicy: '行为与策略',
      tabsTool: '工具描述',
      tabsContext: '运行上下文',
      tabsMessage: '注入消息',
      tabsAgent: 'Agent 预设',
      ownerSystemPrompt: 'system-prompt',
      ownerPersona: 'persona',
      ownerPreset: '预设贡献',
      ownerMcp: 'MCP 服务器',
      ownerSkillCatalog: '技能目录',
      ownerSkillInvocation: '技能调用',
      ownerAgentInstructions: '工作区规则',
      ownerGoal: '目标',
      ownerPlanMode: '计划模式',
      ownerRepeatToolReminder: '重复调用提醒',
      ownerTimeContext: '时间',
      ownerWorkingDirectory: '工作目录',
      ownerRuntimeContext: '运行上下文',
      overridden: '已覆盖',
      disabledChip: '已禁用',
      enable: '启用',
      disable: '禁用',
      enabledDone: '已启用，下一步生效。',
      disabledDone: '已禁用，下一步生效。',
      inventoryError: '读取清单时出错：',
      switchHint: '开关控制这一项是否参与组装：段落和上下文关闭后不再注入提示词；工具描述关闭后使用内置原文；注入消息关闭后会清空已经注入的副本，不再发给模型。覆盖文本会保留。',
      editorLabel: '提示词文本',
      save: '保存',
      saving: '保存中…',
      reset: '恢复默认',
      cancel: '取消',
      saved: '已保存。新的覆盖会在下一个 Agent 步骤或新会话中生效。',
      resetDone: '已恢复默认，下一步生效。',
      saveFailed: '保存失败，请重试。',
      loadFailed: '无法读取提示词清单。',
      retry: '重试',
      loading: '正在读取…',
      empty: '这个分类下没有条目。',
      emptyMessage: '还没有采集到注入消息。先在任意会话里发一条消息，再回到这里。',
      messageHint: '注入消息是 Agent 在步骤之间插入的 user 消息（例如技能目录、工作区规则）。工作区规则按项目隔离，只作用于当前工作区；保存全文后会同时改写已经注入过的同类消息；只做前缀或后缀追加的规则只影响之后注入的消息；关闭会同时清空历史里已注入的副本。',
      waitingForAssembly: '还没有可读的提示词组装结果。先在任意会话里发一条消息，再回到这里。',
      noPresets: '当前没有可用的 Agent 预设。',
      presetDefault: '默认',
      presetsHint: '预设定义 Agent 的工具与提示词组成，来自 YAML 组合而非运行时可写配置，因此这里只读展示。要改变某段提示词，请回到对应分类编辑该段落。',
      applyHint: '覆盖保存在 Harness 数据目录的 .desktop-prompt-studio.json，随应用升级保留；恢复默认会删除对应覆盖规则。',
      previewHint: '这是按当前覆盖规则渲染、即将发送给模型的完整提示词内容（不包含对话历史和用户输入）：系统提示词、工具定义、运行时上下文与注入消息。',
      previewSystem: '系统提示词',
      previewTools: '工具定义',
      previewContext: '运行时上下文',
      previewMessages: '注入消息',
      previewEmpty: '（空）',
      previewNoTools: '没有工具。',
      previewNoMessages: '当前步骤没有注入消息。',
      previewParameters: '参数 Schema',
      previewFailed: '无法渲染完整提示词：',
      agentHint: '当前展示的会话：'
    }

    const en = {
      nav: 'Prompts',
      intro: 'Lists the prompt content this Agent actually assembles. Pick an entry to edit its text and save; the save stores an override rule and never rewrites built-in sources.',
      tabsPrompt: 'Complete prompt',
      tabsIdentity: 'Identity',
      tabsPolicy: 'Behavior',
      tabsTool: 'Tool descriptions',
      tabsContext: 'Runtime context',
      tabsMessage: 'Injected messages',
      tabsAgent: 'Agent presets',
      ownerSystemPrompt: 'system-prompt',
      ownerPersona: 'persona',
      ownerPreset: 'preset',
      ownerMcp: 'MCP server',
      ownerSkillCatalog: 'skill catalog',
      ownerSkillInvocation: 'skill invocation',
      ownerAgentInstructions: 'workspace rules',
      ownerGoal: 'goal',
      ownerPlanMode: 'plan mode',
      ownerRepeatToolReminder: 'repeat-tool reminder',
      ownerTimeContext: 'time',
      ownerWorkingDirectory: 'working directory',
      ownerRuntimeContext: 'runtime context',
      overridden: 'overridden',
      disabledChip: 'disabled',
      enable: 'Enable',
      disable: 'Disable',
      enabledDone: 'Enabled; it applies on the next step.',
      disabledDone: 'Disabled; it applies on the next step.',
      inventoryError: 'Reading the inventory failed:',
      switchHint: 'The switch decides whether an entry takes part in assembly: a disabled section or context is no longer injected, a disabled tool description falls back to the built-in text, and a disabled injected message is also emptied in the log so it is no longer sent to the model. Saved text is kept.',
      editorLabel: 'Prompt text',
      save: 'Save',
      saving: 'Saving…',
      reset: 'Restore default',
      cancel: 'Cancel',
      saved: 'Saved. The override applies on the next Agent step or in a new session.',
      resetDone: 'Restored the default; it applies on the next step.',
      saveFailed: 'Could not save. Try again.',
      loadFailed: 'Could not read the prompt inventory.',
      retry: 'Retry',
      loading: 'Loading…',
      empty: 'No entries in this category.',
      emptyMessage: 'No injected message has been observed yet. Send a message in any session, then come back.',
      messageHint: 'Injected messages are user messages an Agent inserts between steps (skill catalog, workspace rules, …). Workspace rules are scoped to one project and only apply to the current workspace; saving full text also rewrites copies that were already injected; prefix/suffix rules only affect messages injected later; disabling also empties copies already in the log.',
      waitingForAssembly: 'No assembled prompt is available yet. Send a message in any session, then come back.',
      noPresets: 'No Agent presets are available.',
      presetDefault: 'default',
      presetsHint: 'A preset defines the tools and prompt composition of an Agent. It comes from a YAML composition rather than writable runtime configuration, so this view is read-only. To change a text, edit that entry in its category.',
      applyHint: 'Overrides are stored in .desktop-prompt-studio.json under the Harness data directory and survive app upgrades. Restoring the default deletes that override.',
      previewHint: 'The complete prompt content that will be sent to the model under the current rules (conversation history and user input excluded): system prompt, tool definitions, runtime context and injected messages.',
      previewSystem: 'System prompt',
      previewTools: 'Tool definitions',
      previewContext: 'Runtime context',
      previewMessages: 'Injected messages',
      previewEmpty: '(empty)',
      previewNoTools: 'No tools.',
      previewNoMessages: 'This step injects no messages.',
      previewParameters: 'Parameter schema',
      previewFailed: 'Could not render the complete prompt:',
      agentHint: 'Showing session:'
    }

    function apply(ctx) {
      ctx.inject(['slots', 'locale'], (scope) => {
        installStyles()
        scope.locale.register(NS, { zh, en })
        const t = scope.locale.bind(NS)
        scope.slots.inject('settings.section', () => scope.slots.register({
          name: 'settings.section',
          id: 'prompt-studio',
          order: 30,
          label: () => scope.locale.bind(NS)('nav'),
          locale: NS,
          inject: () => ({ t })
        }, PromptStudio))
      })
    }

    exports.apply = apply
    return module.exports
  }
})
