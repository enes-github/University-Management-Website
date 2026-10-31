import { useEffect, useId, useRef, useState } from 'react';

/**
 * A dropdown you can type into to filter, for long lists such as lecturers or courses.
 *
 * - options: [{ value, label, hint?, group? }] — hint is searchable and shown in grey; options with a
 *   group are listed under that heading
 * - value / onChange(value): the selected option's value ('' when nothing is chosen)
 * - emptyLabel: when set, adds a first option with value '' (e.g. "Not assigned yet")
 * - required: blocks form submission while nothing is selected
 */
export default function SearchSelect({ options, value, onChange, placeholder = 'Search…', emptyLabel, required = false, ariaLabel }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const root = useRef(null);
  const list = useRef(null);
  const listId = useId();

  const all = emptyLabel != null ? [{ value: '', label: emptyLabel, empty: true }, ...options] : options;
  const selected = all.find((o) => String(o.value) === String(value ?? ''));
  const q = query.trim().toLowerCase();
  const filtered = all.filter((o) => !q || `${o.label} ${o.hint ?? ''} ${o.group ?? ''}`.toLowerCase().includes(q));

  // Close when clicking anywhere else.
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => root.current && !root.current.contains(e.target) && close();
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  // Keep the highlighted option in view while using the arrow keys.
  useEffect(() => {
    list.current?.querySelector('.active')?.scrollIntoView({ block: 'nearest' });
  }, [active, open]);

  function openList() {
    setOpen(true);
    setQuery('');
    setActive(Math.max(0, all.indexOf(selected)));
  }

  function close() {
    setOpen(false);
    setQuery('');
  }

  function choose(option) {
    onChange(option.value === '' ? '' : String(option.value));
    close();
  }

  function onKeyDown(e) {
    if (!open && (e.key === 'ArrowDown' || e.key === 'Enter')) {
      e.preventDefault();
      openList();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((i) => Math.min(i + 1, filtered.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
    } else if (e.key === 'Enter' && open) {
      e.preventDefault();
      if (filtered[active]) choose(filtered[active]);
    } else if (e.key === 'Escape' && open) {
      e.stopPropagation(); // don't close the surrounding modal
      close();
    } else if (e.key === 'Tab') {
      close();
    }
  }

  let lastGroup;
  return (
    <div className={`search-select ${open ? 'open' : ''}`} ref={root}>
      <input
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-label={ariaLabel}
        value={open ? query : (selected?.label ?? '')}
        placeholder={open ? (selected?.label ?? placeholder) : placeholder}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
          if (!open) setOpen(true);
        }}
        onFocus={openList}
        onClick={() => !open && openList()}
        onKeyDown={onKeyDown}
        required={required && !selected}
        autoComplete="off"
      />
      <span className="search-select-arrow" aria-hidden>
        ▾
      </span>
      {open && (
        <ul className="search-select-list" role="listbox" id={listId} ref={list}>
          {filtered.length === 0 && <li className="search-select-none">No matches for “{query}”</li>}
          {filtered.map((o, i) => {
            const heading = o.group && o.group !== lastGroup ? o.group : null;
            lastGroup = o.group;
            return [
              heading && (
                <li key={`group-${heading}`} className="search-select-group">
                  {heading}
                </li>
              ),
              <li
                key={o.value}
                role="option"
                aria-selected={o === selected}
                className={[i === active && 'active', o === selected && 'selected', o.empty && 'empty'].filter(Boolean).join(' ')}
                onMouseEnter={() => setActive(i)}
                onMouseDown={(e) => {
                  e.preventDefault(); // keep focus in the input
                  choose(o);
                }}
              >
                <span>{o.label}</span>
                {o.hint && <small>{o.hint}</small>}
              </li>,
            ];
          })}
        </ul>
      )}
    </div>
  );
}

/** Departments from /departments as options, grouped by faculty. `departments` may still be loading (null). */
export const departmentOptions = (departments) =>
  (departments ?? []).map((d) => ({ value: d.id, label: `${d.code} — ${d.name}`, group: d.facultyName ?? 'University-wide' }));
