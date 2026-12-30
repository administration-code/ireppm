import { Fragment } from "react";

// Tiny formatter for staff-edited text: blank line = new paragraph, "- " = bullet, **bold**.
function inline(text) {
  return String(text)
    .split(/(\*\*[^*]+\*\*)/g)
    .map((part, i) => (part.startsWith("**") && part.endsWith("**") ? <b key={i}>{part.slice(2, -2)}</b> : <Fragment key={i}>{part}</Fragment>));
}

export default function RichText({ text }) {
  const blocks = String(text || "").trim().split(/\n\s*\n/);
  return blocks.map((block, i) => {
    const lines = block.split("\n").filter((l) => l.trim());
    if (lines.length && lines.every((l) => /^\s*-\s+/.test(l))) {
      return (
        <ul key={i}>
          {lines.map((l, j) => (
            <li key={j}>{inline(l.replace(/^\s*-\s+/, ""))}</li>
          ))}
        </ul>
      );
    }
    return <p key={i}>{inline(lines.join(" "))}</p>;
  });
}
