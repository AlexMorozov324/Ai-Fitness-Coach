/**
 * The four-up calories/protein/carbs/fat readout. Used for daily targets,
 * today's running totals and a generated meal plan's totals — same shape,
 * different numbers, so it lives in one place.
 */
export const MacroTiles = ({
  calories,
  proteinG,
  carbsG,
  fatG,
  caloriesLabel = "Calories",
  size = "md",
}: {
  calories?: number;
  proteinG?: number;
  carbsG?: number;
  fatG?: number;
  /** Meal plans label this column "Total" rather than "Calories". */
  caloriesLabel?: string;
  /** "sm" drops the tile background — used inside the meal-plan card. */
  size?: "sm" | "md";
}) => {
  const tiles = [
    { label: caloriesLabel, value: calories, unit: "kcal", color: "text-amber-300" },
    { label: "Protein", value: proteinG, unit: "g", color: "text-blue-300" },
    { label: "Carbs", value: carbsG, unit: "g", color: "text-green-300" },
    { label: "Fat", value: fatG, unit: "g", color: "text-pink-300" },
  ];

  return (
    <div className="grid grid-cols-4 gap-2">
      {tiles.map(({ label, value, unit, color }) => (
        <div
          key={label}
          className={
            size === "sm"
              ? "text-center"
              : "bg-slate-900/60 rounded-xl p-2.5 text-center border border-slate-700"
          }
        >
          <div className={`text-base font-bold ${color}`}>
            {value ?? "—"}
            <span className="text-xs font-normal ml-0.5">{unit}</span>
          </div>
          <div className="text-xs text-slate-500 mt-0.5">{label}</div>
        </div>
      ))}
    </div>
  );
};
