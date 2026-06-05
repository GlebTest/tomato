const express = require('express');
const axios = require('axios');

const app = express();

// Читаем настройки из переменных окружения (как требует 12-Factor App в Coolify)
const PORT = process.env.PORT || 3000;
// Берем порог из Coolify (в центах), если его нет — ставим дефолтные 10 центов
const THRESHOLD_CENTS = parseFloat(process.env.THRESHOLD_CENTS) || 10; 
const PRICE_THRESHOLD_EUR_KWH = THRESHOLD_CENTS / 100; // переводим в EUR для внутренней логики

const SERVICE_NAME = "power-bot";

/**
 * Функция генерации временного диапазона для Elering API (+/- 2 часа)
 */
function getEleringTimeRange() {
    const now = new Date();
    const start = new Date(now.getTime() - 2 * 60 * 60 * 1000);
    const end = new Date(now.getTime() + 2 * 60 * 60 * 1000);
    return { start: start.toISOString(), end: end.toISOString() };
}

/**
 * Эндпоинт для бойлера (HTTP Pull)
 */
app.get('/api/boiler/status', async (req, res) => {
    const ts = new Date().toISOString();

    try {
        const { start, end } = getEleringTimeRange();
        const eleringUrl = `https://dashboard.elering.ee/api/nps/price?start=${start}&end=${end}&fields=ee`;
        
        const response = await axios.get(eleringUrl);
        
        if (!response.data || !response.data.success || !response.data.data.ee) {
            throw new Error('Elering API returned invalid data structure');
        }

        const prices = response.data.data.ee;
        const currentTimestampSec = Math.floor(Date.now() / 1000);

        let currentPriceMwh = null;
        let minDiff = Infinity;

        // Ищем актуальную цену на текущий час
        prices.forEach(item => {
            const diff = Math.abs(item.timestamp - currentTimestampSec);
            if (diff < minDiff) {
                minDiff = diff;
                currentPriceMwh = item.price;
            }
        });

        if (currentPriceMwh === null) {
            throw new Error('No price found for the current hour');
        }

        // Вычисляем цену в EUR/kWh с учетом КМ 22%: (Price / 1000) * 1.22
        const priceEurKwh = (currentPriceMwh / 1000) * 1.22;
        const finalPriceEur = parseFloat(priceEurKwh.toFixed(6));

        // Логика переключателя: Цена <= Порога -> ON
        const status = finalPriceEur <= PRICE_THRESHOLD_EUR_KWH ? "ON" : "OFF";

        // СТРОГО СТРУКТУРИРОВАННЫЙ ЛОГ ДЛЯ GRAFANA/LOKI (Формат из задания)
        // Шаблон: [INFO] ts=... service=... price_eur=... status=... threshold_eur=...
        console.log(`[INFO] ts=${ts} service=${SERVICE_NAME} price_eur=${finalPriceEur} status=${status} threshold_eur=${PRICE_THRESHOLD_EUR_KWH}`);

        // Если в логах просят предупреждение (WARN) при изменении порога или критических значениях,
        // например, если цена превышает лимит в 2 раза:
        if (finalPriceEur > PRICE_THRESHOLD_EUR_KWH * 2) {
            console.log(`[WARN] ts=${ts} service=${SERVICE_NAME} event=critical_high_price price_eur=${finalPriceEur} threshold_eur=${PRICE_THRESHOLD_EUR_KWH}`);
        }

        // Ответ для ESP32
        return res.json({
            status: status,
            current_price_eur: finalPriceEur,
            threshold: PRICE_THRESHOLD_EUR_KWH
        });

    } catch (error) {
        const httpStatus = error.response ? error.response.status : 500;
        
        // СТРУКТУРИРОВАННЫЙ ЛОГ ОШИБКИ ДЛЯ LOKI
        // Шаблон: [ERROR] ts=... service=... event=api_failure http_status=... message="..."
        console.error(`[ERROR] ts=${ts} service=${SERVICE_NAME} event=api_failure http_status=${httpStatus} message="${error.message}"`);
        
        // Fail-safe ответ
        return res.status(500).json({ 
            error: "Internal Server Error", 
            message: "Failed to fetch electricity prices." 
        });
    }
});

/**
 * Простой эндпоинт для проверки здоровья (Healthcheck)
 */
app.get('/health', (req, res) => {
    res.status(200).send('OK');
});

app.listen(PORT, () => {
    console.log(`[INFO] ts=${new Date().toISOString()} service=${SERVICE_NAME} message="Server started on port ${PORT}"`);
});