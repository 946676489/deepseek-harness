/** Shared approval presentation; each caller retains its decision policy and answer channel. */
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Button, Checkbox, StateDot } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { FactoryComponentPropsOf } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from './contract/slots.ts'
import css from './ApprovalPanel.module.css'
import { ApprovalWarning } from './ApprovalWarning.tsx'

/**
 * Render one decision with caller-owned actions and an optional remember toggle.
 * @param props Request identity, copy, actions and correlated detail.
 * @returns The shared approval card, reset for each request.
 */
export function ApprovalCard(props: FactoryComponentPropsOf<'conversation.approval.card'>) {
  return <ApprovalFlow key={props.requestKey} {...props} />
}

function ApprovalFlow(props: FactoryComponentPropsOf<'conversation.approval.card'>) {
  const {
    requestKey, title, description, subject, warning, allowLabel, canAnswer,
    onAllow, onReject, whitelist, remember, rejectCountdown, t,
  } = props
  const detail = props.callId === undefined ? null : props.renderSlot('conversation.approval.detail', { callId: props.callId })
  const Portal = props.useDocumentPortal()
  const [answered, setAnswered] = useState(false)
  const [remembered, setRemembered] = useState(false)
  const waiting = useRef(false)
  const active = useRef(true)
  const composing = useRef(false)
  const compositionEnded = useRef(false)
  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])
  const currentAllow = remembered && remember !== undefined ? remember.onAllow : onAllow
  const currentReject = remembered && remember !== undefined ? remember.onReject : onReject
  const answer = useCallback((send: () => Promise<void>): void => {
    if (waiting.current || !canAnswer()) return
    waiting.current = true
    setAnswered(true)
    void send().catch(() => {
      if (!active.current || !canAnswer()) return
      waiting.current = false
      setAnswered(false)
    })
  }, [canAnswer])
  const keydown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const element = event.target as Element
    if (event.defaultPrevented || !event.currentTarget.contains(document.activeElement)
      || element.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]') !== null) return
    if (event.key !== 'Enter' && event.key !== 'Escape') return
    if (event.key === 'Enter' && element.closest('button, a[href], [role="button"]') !== null) return
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
    event.preventDefault()
    event.stopPropagation()
    // oxlint-disable-next-line typescript/no-deprecated -- IME 229 covers engines without isComposing.
    if (event.repeat || composing.current || compositionEnded.current || event.nativeEvent.isComposing || event.keyCode === 229) return
    answer(event.key === 'Enter' ? currentAllow : currentReject)
  }
  const answerReject = useCallback(() => { answer(currentReject) }, [answer, currentReject])
  const answerAllow = useCallback(() => { answer(currentAllow) }, [answer, currentAllow])
  const clearCountdown = answered ? undefined : rejectCountdown?.onClear
  let rejectLabel = t('reject')
  if (rejectCountdown !== undefined) {
    const seconds = Math.max(0, Math.ceil(rejectCountdown.remainingMs / 1000))
    rejectLabel = t('rejectCountdown', { seconds })
  }
  return (
    <div className={css.root} data-approval-key={requestKey} aria-busy={answered}
      onKeyDown={keydown}
      onKeyUpCapture={() => { compositionEnded.current = false }}
      onCompositionStartCapture={() => { composing.current = true }}
      onCompositionEndCapture={() => { composing.current = false; compositionEnded.current = true }}>
      <div
        className={[css.card, subject !== undefined && css.withSubject, remember !== undefined && css.withRemember].filter(Boolean).join(' ')}
        onMouseMove={clearCountdown}
        onFocusCapture={clearCountdown}
        onKeyDownCapture={clearCountdown}
      >
        <div className={css.strip}><StateDot state={answered ? 'ongoing' : 'warning'} />{t('waiting')}</div>
        <div
          className={css.body}
          data-approval-scroll=""
          tabIndex={0}
          role="group"
          aria-label={t('detail.aria')}
        >
          {subject !== undefined && <div className={css.subject}>
            {subject.icon !== undefined && <img src={subject.icon} alt="" width={40} height={40} draggable={false} />}
            <strong>{subject.name}</strong>
          </div>}
          <div className={css.heading}>
            <div className={css.headline}>{title}</div>
            {warning !== undefined && <ApprovalWarning warning={warning} Portal={Portal} />}
          </div>
          {description !== undefined && <p className={css.description}>{description}</p>}
          {detail !== null && <div className={css.command}>{detail}</div>}
        </div>
        <div className={css.actionRow}>
          {remember !== undefined && (
            <Checkbox
              className={css.remember}
              checked={remembered}
              disabled={answered}
              label={subject === undefined ? t('rememberChoice') : t('rememberChoiceForApp')}
              onChange={setRemembered}
            />
          )}
          <div className={css.actions}>
            <Button variant="outline" className={css.reject} disabled={answered} onClick={answerReject}>
              {rejectLabel}
            </Button>
            {whitelist !== undefined && (
              <WhitelistGrant whitelist={whitelist} disabled={answered} onAnswer={answer} t={t} />
            )}
            <Button variant="primary" disabled={answered} onClick={answerAllow}>
              {allowLabel ?? t(remember === undefined ? 'allowOnce' : 'allow')}
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}

/**
 * The whitelist tier's third action. No candidates renders the generic grant
 * (the Host records every command the call runs); one candidate renders a named
 * grant; several candidates render a multi-select menu whose confirm action
 * records exactly the selected names.
 */
function WhitelistGrant(props: {
  whitelist: NonNullable<FactoryComponentPropsOf<'conversation.approval.card'>['whitelist']>
  disabled: boolean
  onAnswer: (send: () => Promise<void>) => void
  t: FactoryComponentPropsOf<'conversation.approval.card'>['t']
}) {
  const candidates = props.whitelist.candidates
  const [open, setOpen] = useState(false)
  const [selected, setSelected] = useState<readonly string[]>(candidates)
  const confirm = useCallback((names: readonly string[]): void => {
    props.onAnswer(() => props.whitelist.onConfirm(names))
  }, [props.onAnswer, props.whitelist])
  const confirmAll = useCallback(() => { confirm([]) }, [confirm])
  const confirmSingle = useCallback(() => { confirm(candidates) }, [confirm, candidates])
  const toggleOpen = useCallback(() => { setOpen(value => !value) }, [])
  const confirmSelected = useCallback(() => {
    setOpen(false)
    confirm(selected)
  }, [confirm, selected])
  const toggle = useCallback((name: string): void => {
    setSelected(previous => previous.includes(name)
      ? previous.filter(entry => entry !== name)
      : [...previous, name])
  }, [])
  if (candidates.length === 0) {
    return (
      <Button variant="outline" disabled={props.disabled} onClick={confirmAll}>
        {props.t('whitelist')}
      </Button>
    )
  }
  if (candidates.length === 1) {
    return (
      <Button variant="outline" disabled={props.disabled} onClick={confirmSingle}>
        {props.t('whitelist.single', { cmd: candidates[0] })}
      </Button>
    )
  }
  return (
    <div className={css.whitelistGrant}>
      <Button variant="outline" disabled={props.disabled} onClick={toggleOpen}>
        {props.t('whitelist.title')}
      </Button>
      {open && (
        <div className={css.whitelistMenu} role="menu">
          <div className={css.whitelistMenuTitle}>{props.t('whitelist.title')}</div>
          <div className={css.whitelistOptions}>
            {candidates.map(name => (
              <WhitelistOption key={name} name={name} checked={selected.includes(name)} onToggle={toggle} />
            ))}
          </div>
          <div className={css.whitelistMenuFooter}>
            <Button variant="primary" disabled={props.disabled || selected.length === 0} onClick={confirmSelected}>
              {props.t('whitelist.confirm')}
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}

/**
 * One checkbox of the multi-select menu; owns the per-item toggle callback so
 * the child component receives a stable handler.
 */
function WhitelistOption(props: { name: string; checked: boolean; onToggle: (name: string) => void }) {
  const change = useCallback(() => { props.onToggle(props.name) }, [props.onToggle, props.name])
  return <Checkbox checked={props.checked} label={props.name} onChange={change} />
}
