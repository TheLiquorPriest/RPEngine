// Gives a file's text to the browser as a download under its name: a link to a blob made of it, pressed, and let go after the time the page's
// setting names (`pages.downloadRevokeMs`), by which the browser has taken it.

export function saveAs(name: string, text: string, revokeMs: number): void {
  const url = URL.createObjectURL(new Blob([text], { type: "application/octet-stream" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), revokeMs);
}
