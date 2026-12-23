// What a saved PDF says, with its packed parts unpacked.
import { unzlibSync } from "fflate";

export const pdfText = (pdf: string) =>
  pdf.replace(/\/Filter \/FlateDecode \/Length (\d+) >>\nstream\n([\s\S]*?)\nendstream/g, (all, len, body: string) => {
    if (body.length !== +len) throw new Error("A packed part has the wrong length.");
    return all.slice(0, all.indexOf("stream\n") + 7) + new TextDecoder("latin1").decode(unzlibSync(Uint8Array.from(body, (c) => c.charCodeAt(0)))) + "\nendstream";
  });
