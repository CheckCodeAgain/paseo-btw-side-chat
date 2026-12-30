import type { PickedFile } from "./attachments";

// 只在 Platform.OS === "web" 时使用。插件不引入 DOM 类型库，这里只声明用到的部分。
type WebFile = { name: string; type: string; size: number; arrayBuffer(): Promise<ArrayBuffer> };
type PasteEvent = {
  clipboardData: { files: ArrayLike<WebFile> } | null;
  preventDefault(): void;
};
type WebElement = {
  addEventListener(type: string, listener: (event: never) => void): void;
  removeEventListener(type: string, listener: (event: never) => void): void;
};
type FileInput = WebElement & {
  type: string;
  multiple: boolean;
  files: ArrayLike<WebFile> | null;
  click(): void;
};
declare const document: { createElement(tag: "input"): FileInput };
declare function btoa(binary: string): string;

export function pickWebFiles(onPick: (files: Promise<PickedFile[]>) => void): void {
  const input = document.createElement("input");
  input.type = "file";
  input.multiple = true;
  input.addEventListener("change", () => onPick(read(Array.from(input.files ?? []))));
  input.click();
}

/** 粘贴截图或文件；粘贴文字时不拦截。 */
export function listenForPastedFiles(
  target: unknown,
  onPaste: (files: Promise<PickedFile[]>) => void,
): () => void {
  const element = target as WebElement;
  const listener = (event: PasteEvent) => {
    const files = Array.from(event.clipboardData?.files ?? []);
    if (files.length === 0) return;
    event.preventDefault();
    onPaste(read(files));
  };
  element.addEventListener("paste", listener);
  return () => element.removeEventListener("paste", listener);
}

function read(files: WebFile[]): Promise<PickedFile[]> {
  return Promise.all(
    files.map(async (file) => ({
      name: file.name || "file",
      mimeType: file.type,
      size: file.size,
      data: () => file.arrayBuffer().then(toBase64),
    })),
  );
}

function toBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const step = 0x8000;
  let binary = "";
  for (let start = 0; start < bytes.length; start += step) {
    binary += String.fromCharCode(...bytes.subarray(start, start + step));
  }
  return btoa(binary);
}
