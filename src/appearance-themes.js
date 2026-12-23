// Use the original swatches for the picker, with darker inks for small text.
(function exposeThemes(global) {
  const themes = Object.freeze({
    arctic: {
      colors: ["#E6FBFF", "#7EE6FF", "#2861FF", "#C9A6FF"],
      ink: "#122F4C", accent: "#1853C6", primary: "#148FB9", secondary: "#4164E4"
    },
    mist: {
      colors: ["#B9D8FF", "#D8C5FF", "#D8F8E7", "#E6E9F0"],
      ink: "#263354", accent: "#5554A4", primary: "#6486CF", secondary: "#926BC1"
    },
    coral: {
      colors: ["#FFF3E6", "#FFC6A8", "#FF7B6B", "#B14E3C"],
      ink: "#4B282D", accent: "#A73D31", primary: "#E26955", secondary: "#B14E64"
    },
    ocean: {
      colors: ["#D7F9EE", "#36D9C6", "#0D7F7B", "#062A4A"],
      ink: "#062A4A", accent: "#086F6C", primary: "#0D9289", secondary: "#13558A"
    },
    mint: {
      colors: ["#E8FFF1", "#B8F2D6", "#3ED3A4", "#0E8F6E"],
      ink: "#11372F", accent: "#087354", primary: "#0C9C70", secondary: "#158095"
    },
    aurora: {
      colors: ["#FFE3E8", "#E7D6FF", "#C6CFFF", "#8EB7FF"],
      ink: "#342A50", accent: "#7050A9", primary: "#B568A6", secondary: "#6474D6"
    }
  });
  const defaultTheme = "arctic";
  const normalizeTheme = value => typeof value === "string" && Object.hasOwn(themes, value) ? value : defaultTheme;
  const api = Object.freeze({ themes, defaultTheme, normalizeTheme });
  if (typeof module !== "undefined") module.exports = api;
  else global.AppearanceThemes = api;
})(globalThis);
