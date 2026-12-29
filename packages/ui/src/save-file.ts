/** Hands a file over to the browser's downloads. Nothing is ever opened. */
export function saveFile(file: Blob, name: string): void {
  // A generic type keeps the browser from showing the file instead of saving it.
  const url = URL.createObjectURL(new Blob([file], { type: 'application/octet-stream' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // The browser may take its time before it starts reading.
  window.setTimeout(() => URL.revokeObjectURL(url), 10 * 60_000);
}
