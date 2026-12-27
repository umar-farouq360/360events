interface FileFieldProps {
  id: string;
  label: string;
  accept: string;
  onSelect: (file: File | null) => void;
}

export function FileField({ id, label, accept, onSelect }: FileFieldProps) {
  return (
    <div>
      <label htmlFor={id} className="block text-xs font-semibold mb-1">
        {label}
      </label>
      <input
        id={id}
        type="file"
        accept={accept}
        onChange={(e) => onSelect(e.target.files?.[0] ?? null)}
        className="w-full text-xs file:mr-3 file:px-3 file:py-1.5 file:border file:border-[#E6E2DC] file:rounded file:bg-white file:font-semibold file:cursor-pointer"
      />
    </div>
  );
}
