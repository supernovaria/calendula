/** Joins class names, skipping the falsy ones: cx('row', on && 'is-on'). */
export const cx = (...c: Array<string | false | null | undefined>): string => c.filter(Boolean).join(' ');
