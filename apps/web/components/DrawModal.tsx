"use client";
import type { Building } from "@doodle/shared";
import { api } from "@/lib/api";
import DrawPad from "./DrawPad";

/** Draw a building for one plot. */
export default function DrawModal({ townId, cell, onClose, onPlaced }: {
  townId: string; cell: { x: number; y: number }; onClose: () => void; onPlaced: (b: Building) => void;
}) {
  return (
    <DrawPad
      title={`Draw a building for plot (${cell.x}, ${cell.y})`} submitLabel="Build it!" busyLabel="Building…"
      note="Your plot is held for 10 minutes. An AI will read your drawing and give it a resident."
      onClose={onClose}
      onSubmit={async (image, strokes) => onPlaced(await api.place(townId, { x: cell.x, y: cell.y, image, strokes }))}
    />
  );
}
