/** Keep the URL alive briefly for browsers that start downloads on their next turn. */
export function downloadBlob(data: Blob, name: string) {
  const href = URL.createObjectURL(data);
  const a = document.createElement("a");
  a.href = href;
  a.download = name;
  a.rel = "noopener";
  try {
    a.click();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(href), 30_000);
  }
}
