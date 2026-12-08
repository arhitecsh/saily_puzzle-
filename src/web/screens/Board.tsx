import { useState } from 'react';
import { affectedCells } from '../../shared/puzzle';

interface BoardProps {
  board: number;
  size: 3 | 4;
  onPress: (cell: number) => void;
  disabled?: boolean;
  guided?: boolean;
}

export default function Board({ board, size, onPress, disabled = false, guided = false }: BoardProps) {
  const [preview, setPreview] = useState<number | null>(null);
  const highlighted = preview === null ? [] : affectedCells(preview, size);

  return <div className={`board board--${size}`} role="group" aria-label={`Игровое поле ${size} на ${size}`}
    onPointerLeave={() => setPreview(null)}>
    {Array.from({ length: size * size }, (_, cell) => {
      const lit = Boolean(board & (1 << cell));
      return <button key={cell} type="button" className="cell"
        data-lit={lit} data-affected={highlighted.includes(cell)} data-guided={guided && cell === 4}
        aria-label={`Ряд ${Math.floor(cell / size) + 1}, столбец ${cell % size + 1}: ${lit ? 'горит' : 'погашено'}`}
        aria-pressed={lit} disabled={disabled}
        onPointerEnter={() => setPreview(cell)} onFocus={() => setPreview(cell)} onBlur={() => setPreview(null)}
        onClick={() => onPress(cell)}>
        <svg className="cell-light" viewBox="0 0 32 32" aria-hidden="true">
          <circle cx="16" cy="16" r={lit ? 5 : 3} />
          {lit && <path d="M16 3v3m0 20v3M3 16h3m20 0h3M7 7l2 2m14 14 2 2M7 25l2-2M23 9l2-2" />}
        </svg>
      </button>;
    })}
  </div>;
}
