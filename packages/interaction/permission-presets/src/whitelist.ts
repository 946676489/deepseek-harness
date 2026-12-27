/**
 * Internal home of the whitelist tier's stable key and persisted-list format. The plugin entry exports no value
 * beyond what the Loader reads, so same-package consumers import this module and other packages reach the tier
 * through the service or their own mirror of the key.
 * @module dsh-permission-presets/whitelist
 */
import { z as zod } from 'zod'

/**
 * Canonical name of the whitelist tier: workspace-write confinement whose
 * approved commands run outside the sandbox on later identical calls.
 */
export const WHITELIST_PRESET = 'whitelist'

/** File name holding the persisted command whitelist under the DSH home. */
export const WHITELIST_FILE_NAME = 'permission-whitelist.json'

/** Schema of the persisted whitelist file: a flat list of argument-less command names. */
export const whitelistFileSchema = zod.object({ commands: zod.array(zod.string()) }).strict()
