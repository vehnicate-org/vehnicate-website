// The vehnicate website's side of the game's adapter interface (see src/game/adapters.js).
// Used by the home page, the /game route and the standalone game entry, so all three share the
// same Supabase project and city data without the game importing website code itself.

import { supabase } from '../utils/supabase'
import { fetchCityCoverage, getEventColor } from '../utils/cityCoverage'

export const websiteAdapters = { supabase, fetchCityCoverage, getEventColor }
