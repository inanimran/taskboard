import { describe, expect, it } from "vitest";
import { contentTypeOf, isSafeImage } from "./contentType";
import { cleanFileName } from "./fileName";

const bytes = (text: string) => new Uint8Array(Buffer.from(text, "latin1"));

describe("what a file is", () => {
  it.each([
    ["\x89PNG\r\n\x1a\nrest", "image/png"],
    ["\xff\xd8\xff\xe0rest", "image/jpeg"],
    ["GIF89a", "image/gif"],
    ["RIFF\x01\x02\x03\x04WEBPVP8 ", "image/webp"],
    ["\0\0\0\x1cftypavif\0\0\0\0avifmif1", "image/avif"],
    ["\0\0\0\x18ftypheic\0\0\0\0mif1", "image/heic"],
    ["\0\0\0\x18ftypisom\0\0\0\0mp42", "video/mp4"],
    ["%PDF-1.7", "application/pdf"],
    ["PK\x03\x04", "application/zip"],
    ["<!DOCTYPE html><script>alert(1)</script>", "text/html"],
    ['<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg">', "image/svg+xml"],
    ["name,size\n", "text/plain"],
    ["caf\xc3\xa9 cut in two \xc3", "text/plain"],
    ["a\0b", "application/octet-stream"],
    ["50%\b\b\b60% done\x07", "text/plain"],
    ["\xff\xfe\x00", "application/octet-stream"],
    ["XXXX\x01\x02\xff\x04WEBP", "application/octet-stream"],
    ["", "application/octet-stream"],
  ])("%j is %s", (start, type) => {
    expect(contentTypeOf(bytes(start))).toBe(type);
  });

  it("lets a browser show only plain pictures", () => {
    for (const type of ["image/svg+xml", "text/html", "image/heic", "application/pdf"]) {
      expect(isSafeImage(type), type).toBe(false);
    }
  });
});

describe("file names", () => {
  it.each([
    ["report.pdf", "report.pdf"],
    ["../../etc/passwd", "passwd"],
    ["C:\\Users\\me\\photo.png", "photo.png"],
    ["  two   words .txt ", "two words .txt"],
    ["invoice\u202Efdp.exe", "invoicefdp.exe"],
    ["a\r\nSet-Cookie: x.txt", "a Set-Cookie: x.txt"],
    ["zero\u200B\u2066width.txt", "zerowidth.txt"],
    [".hidden", "hidden"],
    ["...", "file"],
    ["", "file"],
    ["half \ud83d.txt", "half .txt"],
    ["Übersicht 会議.pdf", "Übersicht 会議.pdf"],
  ])("%j becomes %j", (raw, name) => {
    expect(cleanFileName(raw)).toBe(name);
  });

  it("shortens a long name and keeps its ending", () => {
    const name = cleanFileName(`${"😀".repeat(300)}.tar`);
    expect([...name]).toHaveLength(200);
    expect(name.endsWith("😀.tar")).toBe(true);
  });
});
