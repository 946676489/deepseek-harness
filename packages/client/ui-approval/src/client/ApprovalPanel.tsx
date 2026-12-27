/** Composer adapter for one pending tool-approval waterfall. */
import type { ApprovalComposerProps } from './contract/slots.ts'
// Type-only: pulls the `permissions` Session projection key so the whitelist
// preset gate reads through the framework standard projection hook.
import type {} from '@deepseek-ai/dsh-permission-presets/client'

/** Permission preset machine value whose escalation approvals offer a whitelist grant. */
const WHITELIST_PRESET = 'whitelist'

/**
 * Render the shared card using the tool approval's one-shot decision policy.
 * The whitelist grant appears only while the session runs the whitelist preset;
 * an absent or unread projection hides it and leaves the other tiers unchanged.
 * @param props Selector-matched request and standard Slot props.
 * @returns The approval composer takeover.
 */
export function ApprovalPanel(props: ApprovalComposerProps) {
  const approval = props.matched
  const permissions = props.useProjection('permissions')
  const reason = approval.displayReason === undefined ? approval.reason : props.resolveReason(approval.displayReason)
  const whitelistTier = permissions !== undefined && permissions.currentValue === WHITELIST_PRESET
  const candidates = approval.whitelistCandidates
  return props.renderFactorySlot('conversation.approval.card', {
    requestKey: approval.key,
    title: reason ?? props.t('escalation', { toolName: approval.toolName }),
    ...(approval.callId === undefined ? {} : { callId: approval.callId }),
    canAnswer: () => approval.answerable,
    onAllow: () => approval.answer('allowed-once'),
    onReject: () => approval.answer('rejected'),
    ...(whitelistTier
      ? {
        whitelist: {
          candidates: candidates ?? [],
          onConfirm: selected => approval.answer('allowed-whitelist', selected.length > 0 ? selected : undefined),
        },
      }
      : {}),
  })
}
