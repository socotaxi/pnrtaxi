// ============================================================
//  quartiers.js — Quartiers de Pointe-Noire et point de référence
//  Il n'y a pas d'adresses : le passager choisit un quartier et
//  écrit un repère. Le point sert à estimer la distance et le prix.
//  Source : OpenStreetMap (déc. 2026). Liste à compléter au besoin.
// ============================================================

export const ARRONDISSEMENTS = ['Lumumba', 'Mvou-Mvou', 'Tié-Tié', 'Loandjili', 'Mongo-Mpoukou', 'Ngoyo'];

export const QUARTIERS = [
  // Lumumba
  { name: "Aéroport", arr: "Lumumba", lat: -4.8158, lng: 11.8866 },
  { name: "Base Aéroport", arr: "Lumumba", lat: -4.8014, lng: 11.8758 },
  { name: "Centre-ville", arr: "Lumumba", lat: -4.7975, lng: 11.8503 },
  { name: "Côte Sauvage", arr: "Lumumba", lat: -4.8063, lng: 11.8458 },
  { name: "Dambou", arr: "Lumumba", lat: -4.7878, lng: 11.8792 },
  { name: "Djinji", arr: "Lumumba", lat: -4.7961, lng: 11.8386 },
  { name: "Grand Marché", arr: "Lumumba", lat: -4.7873, lng: 11.8681 },
  { name: "Km 4", arr: "Lumumba", lat: -4.805, lng: 11.8676 },
  { name: "La joie du Congo", arr: "Lumumba", lat: -4.7901, lng: 11.8788 },
  { name: "Losange", arr: "Lumumba", lat: -4.8015, lng: 11.8462 },
  { name: "Lumumba", arr: "Lumumba", lat: -4.7839, lng: 11.8667 },
  { name: "Mbemba Coûte Cher", arr: "Lumumba", lat: -4.7861, lng: 11.8811 },
  { name: "Mpita", arr: "Lumumba", lat: -4.8101, lng: 11.8603 },
  { name: "OCH", arr: "Lumumba", lat: -4.795, lng: 11.8769 },
  { name: "Plateau", arr: "Lumumba", lat: -4.7924, lng: 11.8582 },
  { name: "Tchikobo", arr: "Lumumba", lat: -4.7964, lng: 11.843 },
  { name: "Tchimbamba", arr: "Lumumba", lat: -4.8257, lng: 11.8767 },
  { name: "Total Bar", arr: "Lumumba", lat: -4.7886, lng: 11.8738 },
  // Mvou-Mvou
  { name: "Foucks", arr: "Mvou-Mvou", lat: -4.7817, lng: 11.8837 },
  { name: "Jean Baba", arr: "Mvou-Mvou", lat: -4.7808, lng: 11.8748 },
  { name: "Matendé", arr: "Mvou-Mvou", lat: -4.7767, lng: 11.8774 },
  { name: "Mawata", arr: "Mvou-Mvou", lat: -4.7841, lng: 11.8768 },
  { name: "Mvou-Mvou", arr: "Mvou-Mvou", lat: -4.775, lng: 11.8679 },
  { name: "Rex", arr: "Mvou-Mvou", lat: -4.7853, lng: 11.8725 },
  { name: "Roy", arr: "Mvou-Mvou", lat: -4.7825, lng: 11.8723 },
  // Tié-Tié
  { name: "7-7 De Dany", arr: "Tié-Tié", lat: -4.7907, lng: 11.8913 },
  { name: "Bissongo", arr: "Tié-Tié", lat: -4.783, lng: 11.9126 },
  { name: "Camp Sic Tié-Tié", arr: "Tié-Tié", lat: -4.7939, lng: 11.8834 },
  { name: "Congo Malembé", arr: "Tié-Tié", lat: -4.79, lng: 11.8867 },
  { name: "Fond Tié-Tié", arr: "Tié-Tié", lat: -4.8036, lng: 11.8971 },
  { name: "Loussala", arr: "Tié-Tié", lat: -4.7936, lng: 11.918 },
  { name: "Mouyondzi", arr: "Tié-Tié", lat: -4.7996, lng: 11.8866 },
  { name: "Mpaka 120", arr: "Tié-Tié", lat: -4.8082, lng: 11.9058 },
  { name: "Ndaka Soussou", arr: "Tié-Tié", lat: -4.7973, lng: 11.8952 },
  { name: "Ngulu Mango", arr: "Tié-Tié", lat: -4.8329, lng: 11.9367 },
  { name: "Saint-François", arr: "Tié-Tié", lat: -4.7869, lng: 11.8859 },
  { name: "Tié-Tié", arr: "Tié-Tié", lat: -4.7913, lng: 11.8836 },
  { name: "Voungou", arr: "Tié-Tié", lat: -4.7912, lng: 11.9061 },
  // Loandjili
  { name: "Loandjili", arr: "Loandjili", lat: -4.767, lng: 11.8732 },
  { name: "Mbota", arr: "Loandjili", lat: -4.7729, lng: 11.9029 },
  { name: "Mongo Kamba", arr: "Loandjili", lat: -4.7324, lng: 11.9199 },
  { name: "MOVIS", arr: "Loandjili", lat: -4.7748, lng: 11.9153 },
  { name: "Tchiniambi", arr: "Loandjili", lat: -4.7746, lng: 11.8857 },
  // Mongo-Mpoukou
  { name: "Koufoli", arr: "Mongo-Mpoukou", lat: -4.7105, lng: 11.8568 },
  { name: "Nkouikou", arr: "Mongo-Mpoukou", lat: -4.7617, lng: 11.888 },
  { name: "Siafoumou", arr: "Mongo-Mpoukou", lat: -4.7261, lng: 11.8664 },
  { name: "Songolo", arr: "Mongo-Mpoukou", lat: -4.7598, lng: 11.8583 },
  { name: "Tchiali", arr: "Mongo-Mpoukou", lat: -4.7404, lng: 11.8742 },
  { name: "Tchinimina", arr: "Mongo-Mpoukou", lat: -4.7575, lng: 11.877 },
  { name: "Vindoulou", arr: "Mongo-Mpoukou", lat: -4.7045, lng: 11.9349 },
  // Ngoyo
  { name: "Kangala", arr: "Ngoyo", lat: -4.8792, lng: 11.9483 },
  { name: "La poudrière", arr: "Ngoyo", lat: -4.8083, lng: 11.8933 },
  { name: "Mateve", arr: "Ngoyo", lat: -4.8668, lng: 11.923 },
  { name: "Nanga", arr: "Ngoyo", lat: -4.8406, lng: 11.9432 },
  { name: "Ngoyo", arr: "Ngoyo", lat: -4.8431, lng: 11.8985 },
  { name: "Tchilemba", arr: "Ngoyo", lat: -4.8705, lng: 11.9537 },
  { name: "Tchimagni 1", arr: "Ngoyo", lat: -4.8226, lng: 11.8925 },
  { name: "Tchimbambouka", arr: "Ngoyo", lat: -4.8381, lng: 11.9105 },
];

export function findQuartier(name) {
  return QUARTIERS.find(q => q.name === name) || null;
}

// Quartier le plus proche d'un point (GPS ou épingle sur la carte)
export function nearestQuartier(lat, lng) {
  let best = null, bestD = Infinity;
  const k = Math.cos(lat * Math.PI / 180);
  for (const q of QUARTIERS) {
    const d = (q.lat - lat) ** 2 + ((q.lng - lng) * k) ** 2;
    if (d < bestD) { bestD = d; best = q; }
  }
  return best;
}

// Options d'un <select>, groupées par arrondissement
export function quartierOptionsHtml(placeholder = 'Choisir le quartier') {
  const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  return `<option value="">${placeholder}</option>` + ARRONDISSEMENTS.map(a =>
    `<optgroup label="${esc(a)}">` +
    QUARTIERS.filter(q => q.arr === a).map(q => `<option value="${esc(q.name)}">${esc(q.name)}</option>`).join('') +
    '</optgroup>').join('');
}
