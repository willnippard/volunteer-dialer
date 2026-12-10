"use client";

import { Markdown } from "@tiptap/markdown";
import { EditorContent, useEditor, useEditorState, type Editor, type Extensions } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { useState } from "react";

// Underline is off because Markdown has none: it would save as "++text++" and
// volunteers would see the plus signs.
export const callScriptExtensions: Extensions = [
  StarterKit.configure({ underline: false, link: { openOnClick: false } }),
  Markdown,
];

/** Edits a Markdown call script as rich text. `onChange` only fires once the script is edited. */
export function CallScriptEditor({
  script,
  labelledBy,
  onChange,
}: {
  script: string;
  labelledBy: string;
  onChange: (markdown: string) => void;
}) {
  const editor = useEditor({
    extensions: callScriptExtensions,
    content: script,
    contentType: "markdown",
    // Rendered in the browser only; the server has no DOM to build it from.
    immediatelyRender: false,
    editorProps: {
      attributes: { role: "textbox", "aria-multiline": "true", "aria-labelledby": labelledBy },
    },
    onUpdate: ({ editor: updated }) => onChange(updated.getMarkdown()),
  });

  return (
    <div className="script-editor">
      {editor ? <Toolbar editor={editor} /> : null}
      <EditorContent editor={editor} className="script-editor__content" />
    </div>
  );
}

function Toolbar({ editor }: { editor: Editor }) {
  // The address being typed for a link, or null when that isn't open.
  const [linkUrl, setLinkUrl] = useState<string | null>(null);
  const active = useEditorState({
    editor,
    selector: ({ editor: current }) => ({
      bold: current.isActive("bold"),
      italic: current.isActive("italic"),
      bulletList: current.isActive("bulletList"),
      orderedList: current.isActive("orderedList"),
      link: current.isActive("link"),
    }),
  });

  const buttons = [
    { key: "bold", label: "Bold", face: <strong>B</strong>, run: () => editor.chain().focus().toggleBold().run() },
    { key: "italic", label: "Italic", face: <em>I</em>, run: () => editor.chain().focus().toggleItalic().run() },
    {
      key: "bulletList",
      label: "Bulleted list",
      face: "• List",
      run: () => editor.chain().focus().toggleBulletList().run(),
    },
    {
      key: "orderedList",
      label: "Numbered list",
      face: "1. List",
      run: () => editor.chain().focus().toggleOrderedList().run(),
    },
    {
      key: "link",
      label: "Link",
      face: "Link",
      run: () => setLinkUrl((open) => (open === null ? (editor.getAttributes("link").href ?? "") : null)),
    },
  ] as const;

  function applyLink() {
    const typed = (linkUrl ?? "").trim();
    setLinkUrl(null);
    const chain = editor.chain().focus().extendMarkRange("link");
    if (!typed) {
      chain.unsetLink().run();
      return;
    }
    const href = /^[a-z][a-z\d+.-]*:/i.test(typed) ? typed : `https://${typed}`;
    // With nothing selected there's no text to turn into a link, so the
    // address itself goes in.
    if (editor.state.selection.empty && !editor.isActive("link")) {
      chain.insertContent({ type: "text", text: typed, marks: [{ type: "link", attrs: { href } }] }).run();
    } else {
      chain.setLink({ href }).run();
    }
  }

  return (
    <>
      <div className="script-editor__toolbar" role="group" aria-label="Formatting">
        {buttons.map(({ key, label, face, run }) => (
          <button
            key={key}
            type="button"
            aria-label={label}
            aria-pressed={active[key]}
            // Keeps the selection in the script when the button is clicked.
            onMouseDown={(event) => event.preventDefault()}
            onClick={run}
          >
            {face}
          </button>
        ))}
      </div>
      {linkUrl === null ? null : (
        <div className="script-editor__link">
          <input
            aria-label="Link address"
            placeholder="example.ca"
            autoFocus
            value={linkUrl}
            onChange={(event) => setLinkUrl(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                // Otherwise Enter saves the whole form.
                event.preventDefault();
                applyLink();
              } else if (event.key === "Escape") {
                setLinkUrl(null);
                editor.commands.focus();
              }
            }}
          />
          <button type="button" className="text-button" onClick={applyLink}>
            {linkUrl.trim() || !active.link ? "Apply" : "Remove"}
          </button>
        </div>
      )}
    </>
  );
}
