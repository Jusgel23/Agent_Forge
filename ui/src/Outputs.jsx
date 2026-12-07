// What an agent made, under its answer:
// - files (spreadsheets, PDFs, Word documents, CSV, Markdown, JSON) as download cards;
// - charts and images as a grid of rounded cards; click one for a larger view with Download.
// Images are always <img> (never inlined markup), so an SVG can't run scripts.

import { useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Download, File, FileJson, FileSpreadsheet, FileText, FileType, X } from "lucide-react";
import { api } from "./api.js";

export const outputTitle = (name = "") => {
  const base = name.replace(/\.[a-z0-9]+$/i, "").replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  return base ? base.replace(/^\w/, (c) => c.toUpperCase()) : "Chart";
};

const KINDS = {
  xlsx: { label: "Excel", icon: FileSpreadsheet },
  csv: { label: "CSV", icon: FileSpreadsheet },
  pdf: { label: "PDF", icon: FileText },
  docx: { label: "Word", icon: FileType },
  md: { label: "Markdown", icon: FileText },
  txt: { label: "Text", icon: FileText },
  json: { label: "JSON", icon: FileJson },
};

const extOf = (name = "") => (name.split(".").pop() || "").toLowerCase();
const isImage = (o) => !o.mime || o.mime.startsWith("image/");

function size(bytes) {
  if (!bytes && bytes !== 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function FileCards({ files }) {
  return (
    <div className="output-files">
      {files.map((o) => {
        const kind = KINDS[extOf(o.name)] ?? { label: extOf(o.name).toUpperCase() || "File", icon: File };
        const Icon = kind.icon;
        return (
          <a key={o.id} className="output-file" href={api.outputUrl(o)} download={o.name} title={`Download ${o.name}`}>
            <span className="output-file-icon"><Icon aria-hidden="true" /></span>
            <span className="output-file-text">
              <span className="output-file-name clamp-1">{o.name}</span>
              <span className="output-file-meta">{kind.label}{o.size ? ` · ${size(o.size)}` : ""}</span>
            </span>
            <Download className="output-file-dl" aria-hidden="true" />
          </a>
        );
      })}
    </div>
  );
}

export default function Outputs({ outputs }) {
  const [open, setOpen] = useState(null);
  const all = (outputs ?? []).filter((o) => o && o.id);
  const images = all.filter(isImage);
  const files = all.filter((o) => !isImage(o));
  if (!all.length) return null;
  const current = images.find((o) => o.id === open);
  return (
    <>
      {files.length > 0 && <FileCards files={files} />}
      {images.length > 0 && (
        <div className={`outputs ${images.length === 1 ? "single" : ""}`}>
          {images.map((o) => (
            <button key={o.id} className="output-card" onClick={() => setOpen(o.id)} aria-label={`Open ${outputTitle(o.name)}`}>
              <img src={api.outputUrl(o)} alt={outputTitle(o.name)} loading="lazy" />
              <span className="output-name clamp-1">{outputTitle(o.name)}</span>
            </button>
          ))}
          <Dialog.Root open={!!current} onOpenChange={(v) => !v && setOpen(null)}>
            <Dialog.Portal>
              <Dialog.Overlay className="dialog-overlay" />
              <Dialog.Content className="dialog output-dialog">
                <div className="dialog-head">
                  <Dialog.Title className="clamp-1">{current ? outputTitle(current.name) : ""}</Dialog.Title>
                  <div className="row-actions">
                    {current && (
                      <a className="btn small-btn" href={api.outputUrl(current)} download={current.name || "chart"}><Download />Download</a>
                    )}
                    <Dialog.Close asChild><button className="icon-btn" aria-label="Close"><X /></button></Dialog.Close>
                  </div>
                </div>
                <Dialog.Description className="sr-only">A chart the agent drew for this answer.</Dialog.Description>
                {current && <div className="output-large"><img src={api.outputUrl(current)} alt={outputTitle(current.name)} /></div>}
              </Dialog.Content>
            </Dialog.Portal>
          </Dialog.Root>
        </div>
      )}
    </>
  );
}
