const express = require('express');
const axios = require('axios');

const app = express();
// Port pilveserveri jaoks või 3000 lokaalselt
const PORT = process.env.PORT || 3000; 

// Konfigureeritav piirhind (Threshold) eurodes ühe kWh kohta.
// Vaikimisi 10 senti/kWh ehk 0.10 EUR/kWh
const PRICE_THRESHOLD_EUR_KWH = 0.10;

/**
 * Abifunktsioon Eleringi API jaoks vajaliku ajaakna (start/end) tekitamiseks.
 * Pärib andmed praeguse tunni ümber (+/- 2 tundi).
 */
function getEleringTimeRange() {
    const now = new Date();
    const start = new Date(now.getTime() - 2 * 60 * 60 * 1000); // 2 tundi tagasi
    const end = new Date(now.getTime() + 2 * 60 * 60 * 1000);   // 2 tundi edasi
    
    return {
        start: start.toISOString(),
        end: end.toISOString()
    };
}

/**
 * Seadme ainus suhtluskanal (HTTP Pull mudel)
 * GET /api/boiler/status
 */
app.get('/api/boiler/status', async (req, res) => {
    try {
        const { start, end } = getEleringTimeRange();
        
        // Eleringi API endpoint Eesti piirkonna jaoks
        const eleringUrl = `https://dashboard.elering.ee/api/nps/price?start=${start}&end=${end}&fields=ee`;
        
        console.log(`[${new Date().toISOString()}] Päring Eleringi API-sse...`);
        const response = await axios.get(eleringUrl);
        
        if (!response.data || !response.data.success || !response.data.data.ee) {
            throw new Error('Eleringi API vastus oli vigane või tühi');
        }

        const prices = response.data.data.ee;
        const currentTimestampSec = Math.floor(Date.now() / 1000);

        // Otsime massiivist praegusele tunnile kõige tsentreerituma hinna
        let currentPriceMwh = null;
        let minDiff = Infinity;

        prices.forEach(item => {
            const diff = Math.abs(item.timestamp - currentTimestampSec);
            if (diff < minDiff) {
                minDiff = diff;
                currentPriceMwh = item.price;
            }
        });

        if (currentPriceMwh === null) {
            throw new Error('Praeguse tunni elektrihinda ei leitud');
        }

        // --- HINNA ARVUTAMINE JA TEISENDAMINE ---
        // Juhendi valem: (API_PRICE / 1000) * 100 * 1.22 -> annab tulemuseks SENDID (nt 6.1 senti)
        // Kuna aga nõue on, et väärtus oleks EURODES (current_price_eur), siis jagame tulemuse 100-ga:
        // ((currentPriceMwh / 1000) * 100 * 1.22) / 100  taandub matemaatiliselt kujule:
        const priceEurKwh = (currentPriceMwh / 1000) * 1.22;
        
        // Kui õppejõud tahab juhendi näite põhjal väljale "current_price_eur" siiski väärtust SENTIDES (nt 6.1),
        // siis kommenteeri ülemine rida välja ja kasuta hoopis seda alumist rida:
        // const priceEurKwh = (currentPriceMwh / 1000) * 100 * 1.22;

        // Ümardame kuue kohani pärast kommet (nagu nõutud spetsifikatsioonis)
        const finalPrice = parseFloat(priceEurKwh.toFixed(6));

        // --- PIIRHINNA LOOGIKA ---
        // Hind ≤ Piirhind -> SISSE (ON), Hind > Piirhind -> VÄLJA (OFF)
        const status = finalPrice <= PRICE_THRESHOLD_EUR_KWH ? "ON" : "OFF";

        // Struktureeritud logi stdout-i
        console.log(`[LOG] Hind: ${finalPrice} | Piirhind: ${PRICE_THRESHOLD_EUR_KWH} | Otsus: ${status}`);

        // JSON vastus seadmele (ESP32)
        return res.json({
            status: status,
            current_price_eur: finalPrice,
            threshold: PRICE_THRESHOLD_EUR_KWH
        });

    } catch (error) {
        // Veahaldus ja logimine
        console.error(`[ERROR] [${new Date().toISOString()}] Viga päringu töötlemisel:`, error.message);
        
        // HTTP 500 viga. Seade peab säilitama viimase teadaoleva oleku (fail-safe)
        return res.status(500).json({ 
            error: "Internal Server Error", 
            message: "Ei õnnestunud elektrihindu hankida." 
        });
    }
});

// Serveri käivitamine
app.listen(PORT, () => {
    console.log(`Server töötab pordil: ${PORT}`);
});