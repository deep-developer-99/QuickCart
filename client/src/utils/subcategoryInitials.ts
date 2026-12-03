export const subcategoryInitials = (name: unknown) =>
  typeof name === "string" ? (Array.from(name.trim()).slice(0, 2).join("").toUpperCase() || "??") : "??";
