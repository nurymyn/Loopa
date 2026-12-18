const training = { number: '0000000000000042', expiry: '1234', code: '123' } as const;
export type FieldName = keyof typeof training;
export type Progress = Record<FieldName, number>;

// State stores only lengths of matching prefixes of the public exercise.
export function cardProgress(field: FieldName, text: string): number | null {
  const digits = field === 'number' ? text.replace(/ /g, '') :
    field === 'expiry' ? text.replace('/', '') : text;
  return training[field].startsWith(digits) ? digits.length : null;
}

export function cardText(field: FieldName, count: number = training[field].length): string {
  const digits = training[field].slice(0, count);
  if (field === 'number') return digits.replace(/(\d{4})(?=\d)/g, '$1 ');
  if (field === 'expiry' && digits.length > 2) return digits.slice(0, 2) + '/' + digits.slice(2);
  return digits;
}

export function isComplete(progress: Progress) {
  return progress.number === training.number.length &&
    progress.expiry === training.expiry.length && progress.code === training.code.length;
}
