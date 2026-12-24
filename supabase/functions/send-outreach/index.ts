import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { handleOutreach } from './handler.ts'

serve((req) => handleOutreach(req))
