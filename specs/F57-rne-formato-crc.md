# F57 · RNE con el formato oficial de la CRC

Corrige F55 con el Manual Consulta Básica y Masiva RNE v2.0 (jul. 2024) y el ABC del RNE (ago. 2026).

- **Consulta:** un archivo por tipo (correos o teléfonos), sin cabecera, un dato por línea, teléfonos de 10 dígitos, máximo 10.000 datos y 3 MB.
- **Resultado:** `resultado_excluidos_<fecha>.csv` trae solo a los inscritos. **S = recibir, N = no recibir.** F55 lo leía al revés; nunca se cargó un resultado.
- **Quien no aparece está libre:** Trazalo guarda la lista consultada y la cruza. Cualquier «N» excluye el dato. Un archivo de otro tipo, con datos ajenos, vacío o con respuestas distintas de S/N se rechaza entero.
- **Vigencia: 24 horas** (antes 30 días). El registro cambia a diario y la CRC pide consultar siempre antes del envío.
- **Siguiente paso:** la API de la CRC (token de 6 meses), para consultar a diario sin archivos.
