import { useEffect, useState } from "react";
import QRCode from "qrcode";

/** Link a teacher opens (or scans) to land on Profile with the invitation code filled in. */
export const joinLink = (origin: string, code: string) => `${origin}/#/join?code=${code}`;

/** QR of `text`, always black on white so phone cameras read it on the dark theme too. */
export function Qr({ text }: { text: string }) {
  const [src, setSrc] = useState("");
  useEffect(() => { QRCode.toDataURL(text, { margin: 2, width: 480 }).then(setSrc, () => setSrc("")); }, [text]);
  return src ? <img className="qr" src={src} alt="Código QR" width={200} height={200} /> : null;
}
