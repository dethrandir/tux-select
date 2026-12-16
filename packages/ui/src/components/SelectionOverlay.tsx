import { useEffect, useRef, useState } from "react";
import type { TranslationKey } from "@tux-select/core/i18n";
import type { LogicalRect } from "@tux-select/platform-linux";
import {
  isValidSelection,
  type LogicalPoint,
} from "@tux-select/platform-linux/geometry";
import { shouldSkipSelectionForKey } from "../utils/ui-logic.js";

export interface SelectionOverlayProps {
  frozenFrameDataUrl?: string | null;
  t: (key: TranslationKey, vars?: Record<string, string>) => string;
  onRegionSelected: (rect: LogicalRect) => void;
  onTypeToSkip: (initialText: string, cursor: LogicalPoint) => void;
  onDismiss: () => void;
}

interface DragState {
  startX: number;
  startY: number;
  currentX: number;
  currentY: number;
}

function normalizeDragRect(drag: DragState): LogicalRect {
  const x = Math.min(drag.startX, drag.currentX);
  const y = Math.min(drag.startY, drag.currentY);
  const width = Math.abs(drag.currentX - drag.startX);
  const height = Math.abs(drag.currentY - drag.startY);
  return { x, y, width, height };
}

export function SelectionOverlay({
  frozenFrameDataUrl,
  t,
  onRegionSelected,
  onTypeToSkip,
  onDismiss,
}: SelectionOverlayProps) {
  const [drag, setDrag] = useState<DragState | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const pointerRef = useRef<LogicalPoint>({
    x: typeof window !== "undefined" ? Math.round(window.innerWidth / 2) : 0,
    y: typeof window !== "undefined" ? Math.round(window.innerHeight / 2) : 0,
  });

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        dragRef.current = null;
        setDrag(null);
        onDismiss();
        return;
      }

      if (shouldSkipSelectionForKey(event)) {
        event.preventDefault();
        dragRef.current = null;
        setDrag(null);
        onTypeToSkip(event.key, pointerRef.current);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [onDismiss, onTypeToSkip]);

  const handleMouseDown = (event: React.MouseEvent<HTMLDivElement>) => {
    if (event.button !== 0) {
      return;
    }
    const next: DragState = {
      startX: event.clientX,
      startY: event.clientY,
      currentX: event.clientX,
      currentY: event.clientY,
    };
    pointerRef.current = { x: event.clientX, y: event.clientY };
    dragRef.current = next;
    setDrag(next);
  };

  const handleMouseMove = (event: React.MouseEvent<HTMLDivElement>) => {
    pointerRef.current = { x: event.clientX, y: event.clientY };
    if (!dragRef.current) {
      return;
    }
    const next: DragState = {
      ...dragRef.current,
      currentX: event.clientX,
      currentY: event.clientY,
    };
    dragRef.current = next;
    setDrag(next);
  };

  const handleMouseUp = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!dragRef.current) {
      return;
    }
    const finalDrag: DragState = {
      ...dragRef.current,
      currentX: event.clientX,
      currentY: event.clientY,
    };
    dragRef.current = null;
    setDrag(null);

    const rect = normalizeDragRect(finalDrag);
    if (isValidSelection(rect)) {
      onRegionSelected(rect);
    }
  };

  const marqueeRect = drag ? normalizeDragRect(drag) : null;
  const showMarquee =
    marqueeRect !== null && (marqueeRect.width >= 3 || marqueeRect.height >= 3);

  return (
    <div
      className="ts-overlay"
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
    >
      {frozenFrameDataUrl ? (
        <img
          className="ts-overlay-backdrop"
          src={frozenFrameDataUrl}
          alt=""
          draggable={false}
        />
      ) : null}

      {!showMarquee ? <div className="ts-overlay-scrim" /> : null}

      {showMarquee && marqueeRect ? (
        <div
          className="ts-marquee"
          style={{
            left: marqueeRect.x,
            top: marqueeRect.y,
            width: marqueeRect.width,
            height: marqueeRect.height,
          }}
        >
          {isValidSelection(marqueeRect) ? (
            <span className="ts-marquee-size">
              {Math.round(marqueeRect.width)} × {Math.round(marqueeRect.height)}
            </span>
          ) : null}
        </div>
      ) : null}

      <div className="ts-overlay-hint">{t("overlay.hint")}</div>
    </div>
  );
}
