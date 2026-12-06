/**
 * Notices and questions in Tweeq's UI instead of the browser's alert() /
 * confirm(), which block the page and swallow the keyups that come meanwhile
 * (the stuck-key bug keyboardTarget otherwise has to repair).
 */
import {type ConfirmOptions, useModalStore, useToastStore} from 'tweeq'

/** Something worth knowing that needs no answer. Goes by itself. */
export function notify(message: string) {
	useToastStore().show({message, icon: 'mdi:information-outline'})
}

/**
 * Something that failed or could not be done. Stays until dismissed, as an
 * alert() would have, but without stopping anything.
 */
export function notifyError(error: unknown) {
	const message = error instanceof Error ? error.message : String(error)
	useToastStore().show({message, icon: 'mdi:alert-circle', tone: 'error', duration: 0})
}

/** Ask whether to go ahead. Resolves true to go ahead. */
export function ask(message: string, options: Omit<ConfirmOptions, 'message'> = {}) {
	return useModalStore().confirm({...options, message})
}
