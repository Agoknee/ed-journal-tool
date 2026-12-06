import { useEffect, useId, useState } from 'react';
import { formatNumber } from '../format.js';

// More than this and the list asks for more typing instead; long lists are slow to scan anyway.
const SHOWN_CHOICE_COUNT = 50;

/**
 * A filter choice ({ value, label, count }) found by typing, for lists too long for a drop-down
 * (every victim or faction ever fought). Typing narrows the list to names containing the text;
 * arrow keys and Enter, or a click, choose one. × or Escape goes back to "All".
 */
export default function ChoiceSearch({ label, value, choices = [], onChange, formatLabel = (text) => text }) {
  const listId = useId();
  // What's typed while the list is open; null while it's closed, when the chosen name shows.
  const [text, setText] = useState(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const isOpen = text !== null;
  const displayLabel = (choice) => formatLabel(choice.label) ?? choice.label;
  const chosen = choices.find((choice) => choice.value === value);
  const chosenLabel = value ? (chosen ? displayLabel(chosen) : value) : '';
  const needle = (text ?? '').trim().toLowerCase();
  // The name as shown or as given (a system's full name, when it's shown shortened).
  const matches = needle
    ? choices.filter((choice) => displayLabel(choice).toLowerCase().includes(needle) || String(choice.label).toLowerCase().includes(needle))
    : choices;
  const shownChoices = matches.slice(0, SHOWN_CHOICE_COUNT);
  const optionId = (index) => `${listId}-option-${index}`;

  // Keep the choice picked with the arrow keys in view.
  useEffect(() => {
    if (isOpen) document.getElementById(optionId(activeIndex))?.scrollIntoView({ block: 'nearest' });
  });

  const choose = (choiceValue) => {
    onChange(choiceValue);
    setText(null);
  };

  const handleKeyDown = (keyEvent) => {
    if (keyEvent.key === 'ArrowDown' || keyEvent.key === 'ArrowUp') {
      keyEvent.preventDefault();
      if (!isOpen) setText('');
      const step = keyEvent.key === 'ArrowDown' ? 1 : -1;
      setActiveIndex((index) => Math.max(0, Math.min(shownChoices.length - 1, index + step)));
    } else if (keyEvent.key === 'Enter' && isOpen && shownChoices[activeIndex]) {
      keyEvent.preventDefault();
      choose(shownChoices[activeIndex].value);
    } else if (keyEvent.key === 'Escape') {
      if (isOpen && text) setText('');
      else if (value) choose('');
      else setText(null);
    }
  };

  return (
    <div className="choice-search">
      <input
        type="text"
        role="combobox"
        aria-label={label}
        aria-expanded={isOpen}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={isOpen && shownChoices[activeIndex] ? optionId(activeIndex) : undefined}
        // While typing, the chosen name stays visible as the placeholder.
        placeholder={chosenLabel || label}
        value={isOpen ? text : chosenLabel}
        onFocus={() => {
          setText('');
          setActiveIndex(0);
        }}
        onChange={(changeEvent) => {
          setText(changeEvent.target.value);
          setActiveIndex(0);
        }}
        onBlur={() => setText(null)}
        onKeyDown={handleKeyDown}
      />
      {value && !isOpen && (
        <button type="button" className="choice-search-clear" onClick={() => choose('')} aria-label={`Clear: ${label}`} title={label}>×</button>
      )}
      {isOpen && (
        <ul id={listId} role="listbox" className="choice-search-list">
          {shownChoices.map((choice, index) => (
            <li
              key={choice.value}
              id={optionId(index)}
              role="option"
              aria-selected={index === activeIndex}
              className={index === activeIndex ? 'choice-search-option choice-search-option-active' : 'choice-search-option'}
              // Before the input's blur closes the list.
              onMouseDown={(mouseEvent) => {
                mouseEvent.preventDefault();
                choose(choice.value);
              }}
              onMouseEnter={() => setActiveIndex(index)}
            >
              <span>{displayLabel(choice)}</span>
              <span className="muted">{formatNumber(choice.count)}</span>
            </li>
          ))}
          {matches.length === 0 && <li className="choice-search-note muted">No matches</li>}
          {matches.length > shownChoices.length && (
            <li className="choice-search-note muted">{formatNumber(matches.length - shownChoices.length)} more: keep typing</li>
          )}
        </ul>
      )}
    </div>
  );
}
