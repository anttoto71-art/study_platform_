import React, {useCallback, useEffect, useRef, useState} from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Eraser,
  Grid3x3,
  ImagePlus,
  PenTool,
  Square,
  Trash2,
  Undo2,
  AlignJustify,
} from 'lucide-react';

type BoardBg = 'blank' | 'lined' | 'grid';
type BoardTool = 'pen' | 'eraser';

interface Point {
  x: number;
  y: number;
}

interface Stroke {
  tool: BoardTool;
  color: string;
  size: number;
  points: Point[];
}

interface PageState {
  image: HTMLImageElement | null;
  strokes: Stroke[];
}

const CANVAS_W = 1280;
const CANVAS_H = 720;

const PEN_COLORS = [
  {id: 'black', value: '#0f172a', label: 'أسود'},
  {id: 'blue', value: '#0B57D0', label: 'أزرق'},
  {id: 'red', value: '#dc2626', label: 'أحمر'},
  {id: 'green', value: '#059669', label: 'أخضر'},
  {id: 'orange', value: '#ea580c', label: 'برتقالي'},
];

const PEN_SIZES = [
  {value: 3, label: 'رفيع'},
  {value: 6, label: 'متوسط'},
  {value: 11, label: 'عريض'},
];

export interface MeetingWhiteboardProps {
  initialFiles?: File[] | null;
  onClearInitialFiles?: () => void;
  onCanvasReady: (canvas: HTMLCanvasElement) => void;
  onStop: () => void;
}

function drawBackground(ctx: CanvasRenderingContext2D, bg: BoardBg, image: HTMLImageElement | null) {
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);

  if (bg === 'lined') {
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 1.5;
    for (let y = 64; y < CANVAS_H; y += 44) {
      ctx.beginPath();
      ctx.moveTo(32, y);
      ctx.lineTo(CANVAS_W - 32, y);
      ctx.stroke();
    }
    ctx.strokeStyle = '#fca5a5';
    ctx.beginPath();
    ctx.moveTo(CANVAS_W - 88, 0);
    ctx.lineTo(CANVAS_W - 88, CANVAS_H);
    ctx.stroke();
  } else if (bg === 'grid') {
    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 1;
    for (let x = 0; x <= CANVAS_W; x += 40) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, CANVAS_H);
      ctx.stroke();
    }
    for (let y = 0; y <= CANVAS_H; y += 40) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(CANVAS_W, y);
      ctx.stroke();
    }
  }

  if (image) {
    const scale = Math.min(CANVAS_W / image.naturalWidth, CANVAS_H / image.naturalHeight);
    const w = image.naturalWidth * scale;
    const h = image.naturalHeight * scale;
    const x = (CANVAS_W - w) / 2;
    const y = (CANVAS_H - h) / 2;
    ctx.drawImage(image, x, y, w, h);
  }
}

function drawStroke(ctx: CanvasRenderingContext2D, stroke: Stroke) {
  if (stroke.points.length === 0) return;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = stroke.tool === 'eraser' ? '#ffffff' : stroke.color;
  ctx.lineWidth = stroke.tool === 'eraser' ? stroke.size * 4 : stroke.size;
  ctx.beginPath();
  ctx.moveTo(stroke.points[0].x, stroke.points[0].y);
  if (stroke.points.length === 1) {
    ctx.lineTo(stroke.points[0].x + 0.1, stroke.points[0].y + 0.1);
  } else {
    for (let i = 1; i < stroke.points.length; i += 1) {
      ctx.lineTo(stroke.points[i].x, stroke.points[i].y);
    }
  }
  ctx.stroke();
  ctx.restore();
}

export const MeetingWhiteboard: React.FC<MeetingWhiteboardProps> = ({
  initialFiles,
  onClearInitialFiles,
  onCanvasReady,
  onStop,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const pagesRef = useRef<PageState[]>([{image: null, strokes: []}]);
  const activeStrokeRef = useRef<Stroke | null>(null);
  const bgRef = useRef<BoardBg>('blank');
  const pageIndexRef = useRef(0);
  const readyCalledRef = useRef(false);

  const [tool, setTool] = useState<BoardTool>('pen');
  const [color, setColor] = useState<string>(PEN_COLORS[1].value);
  const [size, setSize] = useState<number>(PEN_SIZES[1].value);
  const [bg, setBg] = useState<BoardBg>('blank');
  const [pageIndex, setPageIndex] = useState(0);
  const [pageCount, setPageCount] = useState(1);

  bgRef.current = bg;
  pageIndexRef.current = pageIndex;

  const redraw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const page = pagesRef.current[pageIndexRef.current] || {image: null, strokes: []};
    drawBackground(ctx, bgRef.current, page.image);
    for (const s of page.strokes) {
      drawStroke(ctx, s);
    }
    if (activeStrokeRef.current) {
      drawStroke(ctx, activeStrokeRef.current);
    }
  }, []);

  useEffect(() => {
    redraw();
  }, [bg, pageIndex, pageCount, redraw]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || readyCalledRef.current) return;
    readyCalledRef.current = true;
    redraw();
    onCanvasReady(canvas);
  }, [onCanvasReady, redraw]);

  const loadFiles = useCallback(
    async (files: FileList | File[]) => {
      const list = Array.from(files).filter((f) => f.type.startsWith('image/')).slice(0, 20);
      if (list.length === 0) return;
      const loaded: HTMLImageElement[] = [];
      for (const file of list) {
        const img = await new Promise<HTMLImageElement | null>((resolve) => {
          const url = URL.createObjectURL(file);
          const el = new Image();
          el.onload = () => {
            URL.revokeObjectURL(url);
            resolve(el);
          };
          el.onerror = () => {
            URL.revokeObjectURL(url);
            resolve(null);
          };
          el.src = url;
        });
        if (img) loaded.push(img);
      }
      if (loaded.length === 0) return;
      const isSingleEmpty =
        pagesRef.current.length === 1 &&
        !pagesRef.current[0].image &&
        pagesRef.current[0].strokes.length === 0;
      const newPages: PageState[] = loaded.map((image) => ({image, strokes: []}));
      if (isSingleEmpty) {
        pagesRef.current = newPages;
        setPageIndex(0);
      } else {
        const startIdx = pagesRef.current.length;
        pagesRef.current = [...pagesRef.current, ...newPages];
        setPageIndex(startIdx);
      }
      setPageCount(pagesRef.current.length);
      requestAnimationFrame(redraw);
    },
    [redraw],
  );

  useEffect(() => {
    if (!initialFiles || initialFiles.length === 0) return;
    void loadFiles(initialFiles);
    if (onClearInitialFiles) onClearInitialFiles();
  }, [initialFiles, loadFiles, onClearInitialFiles]);

  const getCanvasPoint = (e: React.PointerEvent<HTMLCanvasElement>): Point => {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    const scaleX = CANVAS_W / rect.width;
    const scaleY = CANVAS_H / rect.height;
    return {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top) * scaleY,
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    const pt = getCanvasPoint(e);
    activeStrokeRef.current = {
      tool,
      color,
      size,
      points: [pt],
    };
    redraw();
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const stroke = activeStrokeRef.current;
    if (!stroke) return;
    e.preventDefault();
    const pt = getCanvasPoint(e);
    stroke.points.push(pt);
    redraw();
  };

  const finishStroke = () => {
    const stroke = activeStrokeRef.current;
    if (!stroke) return;
    activeStrokeRef.current = null;
    const page = pagesRef.current[pageIndexRef.current];
    if (page) {
      page.strokes.push(stroke);
    }
    redraw();
  };

  const handleUndo = () => {
    const page = pagesRef.current[pageIndexRef.current];
    if (!page || page.strokes.length === 0) return;
    page.strokes.pop();
    redraw();
  };

  const handleClear = () => {
    const page = pagesRef.current[pageIndexRef.current];
    if (!page) return;
    page.strokes = [];
    redraw();
  };

  const cycleBg = () => {
    setBg((prev) => (prev === 'blank' ? 'lined' : prev === 'lined' ? 'grid' : 'blank'));
  };

  const addBlankPage = () => {
    pagesRef.current = [...pagesRef.current, {image: null, strokes: []}];
    const nextIdx = pagesRef.current.length - 1;
    setPageCount(pagesRef.current.length);
    setPageIndex(nextIdx);
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-slate-950">
      {/* Compact Whiteboard Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 px-2 py-1.5 bg-slate-900 border-b border-slate-800 shrink-0">
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            onClick={() => setTool('pen')}
            title="قلم"
            className={`inline-flex h-7 w-7 items-center justify-center rounded-lg cursor-pointer ${
              tool === 'pen' ? 'bg-[#0B57D0] text-white' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
            }`}
          >
            <PenTool className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setTool('eraser')}
            title="ممحاة"
            className={`inline-flex h-7 w-7 items-center justify-center rounded-lg cursor-pointer ${
              tool === 'eraser' ? 'bg-amber-500 text-slate-950' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
            }`}
          >
            <Eraser className="w-3.5 h-3.5" />
          </button>

          <span className="mx-0.5 h-5 w-px bg-slate-700" />

          {PEN_COLORS.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => {
                setTool('pen');
                setColor(c.value);
              }}
              title={c.label}
              aria-label={c.label}
              className={`h-5 w-5 rounded-full border-2 cursor-pointer transition-transform ${
                tool === 'pen' && color === c.value ? 'border-white scale-110' : 'border-slate-600'
              }`}
              style={{backgroundColor: c.value}}
            />
          ))}

          <span className="mx-0.5 h-5 w-px bg-slate-700 hidden sm:inline-block" />

          <button
            type="button"
            onClick={() => {
              const idx = PEN_SIZES.findIndex((s) => s.value === size);
              setSize(PEN_SIZES[(idx + 1) % PEN_SIZES.length].value);
            }}
            title="حجم الخط"
            className="inline-flex h-7 items-center gap-1 rounded-lg bg-slate-800 hover:bg-slate-700 px-2 text-[10px] font-bold text-slate-200 cursor-pointer"
          >
            <span
              className="rounded-full bg-white"
              style={{width: Math.max(5, size), height: Math.max(5, size)}}
            />
            <span className="hidden sm:inline">
              {PEN_SIZES.find((s) => s.value === size)?.label}
            </span>
          </button>

          <button
            type="button"
            onClick={cycleBg}
            title="تغيير خلفية السبورة (أبيض / مسطر / مربعات)"
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
          >
            {bg === 'blank' ? (
              <Square className="w-3.5 h-3.5" />
            ) : bg === 'lined' ? (
              <AlignJustify className="w-3.5 h-3.5" />
            ) : (
              <Grid3x3 className="w-3.5 h-3.5" />
            )}
          </button>

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            title="عرض صورة أو صفحة كتاب"
            className="inline-flex h-7 items-center gap-1 rounded-lg bg-emerald-600/90 hover:bg-emerald-600 px-2 text-[10px] font-bold text-white cursor-pointer"
          >
            <ImagePlus className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">صورة</span>
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files) void loadFiles(e.target.files);
              e.target.value = '';
            }}
          />

          <button
            type="button"
            onClick={handleUndo}
            title="تراجع"
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
          >
            <Undo2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={handleClear}
            title="مسح الصفحة"
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-slate-800 hover:bg-red-900/60 text-red-300 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Page navigation + Stop */}
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            disabled={pageIndex <= 0}
            onClick={() => setPageIndex((i) => Math.max(0, i - 1))}
            title="الصفحة السابقة"
            className="inline-flex h-7 w-6 items-center justify-center rounded-md bg-slate-800 text-slate-200 disabled:opacity-35 cursor-pointer"
          >
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
          <span className="text-[10px] font-mono font-bold text-slate-300 px-1 tabular-nums">
            {pageIndex + 1}/{pageCount}
          </span>
          <button
            type="button"
            onClick={() => {
              if (pageIndex < pageCount - 1) setPageIndex((i) => i + 1);
              else addBlankPage();
            }}
            title={pageIndex < pageCount - 1 ? 'الصفحة التالية' : 'إضافة صفحة جديدة'}
            className="inline-flex h-7 w-6 items-center justify-center rounded-md bg-slate-800 text-slate-200 cursor-pointer"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onStop}
            className="mr-1 rounded-lg bg-red-600 hover:bg-red-700 px-2.5 py-1 text-[10px] font-bold text-white cursor-pointer"
          >
            إيقاف
          </button>
        </div>
      </div>

      {/* Live Canvas Stage */}
      <div className="flex-1 min-h-0 w-full flex items-center justify-center bg-slate-950 p-1.5 sm:p-2 overflow-hidden">
        <canvas
          ref={canvasRef}
          width={CANVAS_W}
          height={CANVAS_H}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={finishStroke}
          onPointerCancel={finishStroke}
          className="max-w-full max-h-full aspect-video rounded-lg bg-white shadow-lg touch-none select-none cursor-crosshair"
        />
      </div>
    </div>
  );
};
