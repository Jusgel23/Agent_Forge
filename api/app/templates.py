"""Starter templates: broad ideas to get you going, not finished specs. Each fills the build box
with a short sentence that has [blanks] to replace; the first blank is selected so you can type
over it. Agent Forge asks follow-up questions if anything is still unclear.
"""

__all__ = ["TEMPLATES"]

TEMPLATES = [
    {"id": "ask-data", "title": "Ask questions about data", "category": "Understand", "icon": "table",
     "needs_files": True, "accepts": ".csv,.xlsx,.pdf",
     "blurb": "Upload a spreadsheet or document and ask it anything.",
     "prompt": "An agent that answers questions about [my data]."},
    {"id": "summarize", "title": "Summarize", "category": "Understand", "icon": "file-text",
     "needs_files": False,
     "blurb": "Turn something long into the parts that matter.",
     "prompt": "An agent that summarizes [what] into [a short summary / key points / a table]."},
    {"id": "explain", "title": "Explain a topic", "category": "Understand", "icon": "lightbulb",
     "needs_files": False,
     "blurb": "Clear explanations at the level you want.",
     "prompt": "An agent that explains [a topic] in plain language."},

    {"id": "report", "title": "Make a report", "category": "Create", "icon": "file-bar-chart",
     "needs_files": False,
     "blurb": "A report, spreadsheet or document, ready to download.",
     "prompt": "An agent that creates a [report / spreadsheet / document] about [what]."},
    {"id": "transform", "title": "Transform a file", "category": "Create", "icon": "sheet",
     "needs_files": True, "accepts": ".csv,.xlsx,.pdf",
     "blurb": "Clean, combine, convert or reshape files.",
     "prompt": "An agent that takes [my files] and turns them into [what I need]."},
    {"id": "extract", "title": "Pull out details", "category": "Create", "icon": "search",
     "needs_files": True, "accepts": ".pdf,.csv,.xlsx",
     "blurb": "Find specific information and collect it in one place.",
     "prompt": "An agent that finds [which details] in [my documents] and collects them in [a table / a spreadsheet]."},

    {"id": "updates", "title": "Keep me updated", "category": "Stay on top", "icon": "sunrise",
     "needs_files": False,
     "blurb": "A regular update on something you follow.",
     "prompt": "An agent that gives me an update on [something I follow]."},
    {"id": "watch", "title": "Watch for changes", "category": "Stay on top", "icon": "radar",
     "needs_files": False,
     "blurb": "Tells you when something changes or crosses a line.",
     "prompt": "An agent that checks [what] and tells me when [something changes]."},

    {"id": "compare", "title": "Compare and decide", "category": "Decide", "icon": "columns",
     "needs_files": False,
     "blurb": "Weigh options side by side and get a recommendation.",
     "prompt": "An agent that compares [options] and recommends one for [my situation]."},
    {"id": "plan", "title": "Plan something", "category": "Decide", "icon": "calendar",
     "needs_files": False,
     "blurb": "Turn a goal into steps.",
     "prompt": "An agent that helps me plan [what] step by step."},

    {"id": "workflow", "title": "Multi-step workflow", "category": "Automate", "icon": "workflow",
     "needs_files": False,
     "blurb": "Several steps in a row, each handing its result to the next.",
     "prompt": "A workflow that first [does this], then [does that], and finally [delivers this]."},
]
