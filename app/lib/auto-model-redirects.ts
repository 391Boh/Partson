// Confirmed malformed 1C rows with matching model, production years and groups.
// Never strip numeric suffixes generally: other pairs have different year ranges.
export const duplicateModelTargets = new Map([
  ["KIA::Sportage I , 1993-2006)", "Sportage I"],
  ["MERCEDES-BENZ::G-klasse I W460; W461 , 1", "G-klasse I W460; W461"],
  ["SUZUKI::Jimny III , 1998-2005)", "Jimny III"],
  ["SUZUKI::Jimny III Рестайлинг , 20", "Jimny III Рестайлинг"],
]);
