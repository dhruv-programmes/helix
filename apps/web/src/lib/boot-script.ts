/**
 * Runs before the first paint, so the right theme and density are there from the start instead of flashing.
 * Kept as a string because it has to be inline; the server allows it by hash.
 */
export const APPEARANCE_KEY = "helix:appearance";
export const bootScript = `(function(){var d=document.documentElement,a={};try{a=JSON.parse(localStorage.getItem("${APPEARANCE_KEY}"))||{}}catch(e){}
var t=a.theme||"system";if(t==="dark"||(t==="system"&&matchMedia("(prefers-color-scheme: dark)").matches))d.classList.add("dark");
d.dataset.accent=a.accent||"blue";d.dataset.density=a.density||"comfortable"})()`;
