const $ = (id) => document.getElementById(id);
const inputs = [...document.querySelectorAll('input, select')];
const storageKey = 'cottage-heating-settings-v1';
const pelletKwh = 4.8;
const cottageArea = 215;
const annualSpaceHeatingKwh = 34178.45;
const assumedHeatingDegreeDays = 3000;
const baselineHeatLoss = annualSpaceHeatingKwh / (assumedHeatingDegreeDays * 24);

const settings = {
  insulation: { good: 0.65, average: 1, poor: 1.5 }, // Relative to the cottage EPC estimate
  mass: { light: 0.07, medium: 0.13, heavy: 0.23 },       // kWh/K per m²
  appliance: {
    grant: { startupKg: 0.09, preheatHours: 2.2 },
    air: { startupKg: 0.055, preheatHours: 1.2 },
    hydro: { startupKg: 0.075, preheatHours: 1.8 },
    boiler: { startupKg: 0.09, preheatHours: 2.2 }
  }
};

function timeNumber(value) {
  const [hours, minutes] = value.split(':').map(Number);
  return hours + minutes / 60;
}

function schedule() {
  const start = timeNumber($('away-start').value || '08:00');
  const end = timeNumber($('away-end').value || '17:30');
  const active = $('day-routine').value === 'away' && end > start;
  return { start, end, active, recoveryStart: Math.max(start, end - +$('preheat').value) };
}

function numericInput(id) {
  const input = $(id);
  const value = input.value === '' ? Number(input.defaultValue) : Number(input.value);
  return Math.max(Number(input.min), Math.min(Number(input.max), value));
}

function model(strategy) {
  const area = +$('area').value;
  const outside = +$('outside').value;
  const comfort = +$('comfort').value;
  const away = Math.min(comfort, +$('away-temp').value);
  const routine = schedule();
  const minPower = numericInput('min-output');
  const maxPower = Math.max(minPower, numericInput('max-output'));
  const efficiency = +$('efficiency').value / 100;
  const heatLoss = baselineHeatLoss * settings.insulation[$('insulation').value] * area / cottageArea;
  const capacity = settings.mass[$('mass').value] * area;
  const appliance = settings.appliance[$('appliance').value];
  const dt = 1 / 6;
  const days = 4;
  let indoor = comfort;
  let running = false;
  let pellets = 0;
  let runHours = 0;
  let starts = 0;
  let final = [];

  for (let step = 0; step < days * 24 / dt; step++) {
    const hour = (step * dt) % 24;
    const day = Math.floor(step * dt / 24);
    const isAway = routine.active && hour >= routine.start && hour < routine.recoveryStart;
    const target = strategy === 'setback' && isAway ? away : comfort;
    const turnOnAt = target - 0.2;
    const turnOffAt = target + 0.15;
    if (!running && indoor < turnOnAt) {
      running = true;
      if (day === days - 1) { starts++; pellets += appliance.startupKg; }
    } else if (running && indoor > turnOffAt) {
      running = false;
    }

    let output = 0;
    if (running) {
      const holdingPower = Math.max(0, heatLoss * (indoor - outside));
      const recoveryPower = Math.max(0, (target - indoor) * capacity / Math.max(.45, appliance.preheatHours));
      output = Math.min(maxPower, Math.max(minPower, holdingPower + recoveryPower));
    }
    const loss = Math.max(0, heatLoss * (indoor - outside));
    indoor += (output - loss) * dt / capacity;
    if (day === days - 1) {
      if (running) { runHours += dt; pellets += output * dt / (efficiency * pelletKwh); }
      final.push({ hour: hour + dt, indoor, target, running });
    }
  }
  const recoveryTemp = final.find(p => p.hour >= routine.end - 1e-8)?.indoor ?? final[0].indoor;
  return { pellets, runHours, starts, points: final, recoveryTemp, comfort, maxPower, heatLoss };
}

function money(value) { return new Intl.NumberFormat('en-GB', { style:'currency', currency:'GBP' }).format(value); }

function hotWaterDemand() {
  const people = +$('people').value;
  const showers = people * +$('showers').value;
  const showerLitres = showers * +$('shower-minutes').value * +$('shower-flow').value;
  const litres = showerLitres + people * +$('other-water').value + 80 * +$('baths').value;
  const waterHeat = litres * (40 - +$('cold-water').value) * 0.001163;
  const totalHeat = waterHeat + +$('water-loss').value;
  const pelletHeated = $('water-source').value === 'auto' && $('appliance').value !== 'air';
  const efficiency = +$('efficiency').value / 100;
  return { showers, litres, totalHeat, pelletHeated, pellets: pelletHeated ? totalHeat / (efficiency * pelletKwh) : 0 };
}

function duration(hours) {
  const minutes = Math.round(hours * 60);
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

function showResult(prefix, result, water) {
  const hopper = Math.max(0, numericInput('hopper') * +$('fill').value / 100 - +$('reserve').value);
  const costPerKg = numericInput('bag-price') / 15;
  $(`${prefix}-kg`).textContent = result.pellets.toFixed(1);
  $(`${prefix}-cost`).textContent = money(result.pellets * costPerKg);
  $(`${prefix}-runtime`).textContent = duration(result.runHours);
  $(`${prefix}-starts`).textContent = result.starts === 1 ? '1 start' : `${result.starts} starts`;
  $(`${prefix}-hopper`).textContent = hopper === 0 ? 'Refill due' : result.pellets > 0 ? `${(hopper / result.pellets).toFixed(1)} days` : 'No demand';
  $(`${prefix}-space`).textContent = `${(result.pellets - water.pellets).toFixed(1)} kg`;
  $(`${prefix}-water`).textContent = water.pelletHeated ? `${water.pellets.toFixed(1)} kg` : 'Separate supply';
}

function pathFor(points, key, x, y) {
  return points.map((point, index) => `${index ? 'L' : 'M'}${x(point.hour).toFixed(1)},${y(point[key]).toFixed(1)}`).join(' ');
}

function drawChart(steady, setback) {
  const width = 1100, height = 255, left = 40, right = 12, top = 14, bottom = 32;
  const all = [...steady.points, ...setback.points];
  const minT = Math.floor(Math.min(...all.map(p => Math.min(p.indoor, p.target))) - 1);
  const maxT = Math.ceil(Math.max(...all.map(p => Math.max(p.indoor, p.target))) + 1);
  const x = h => left + h / 24 * (width - left - right);
  const y = t => top + (maxT - t) / (maxT - minT) * (height - top - bottom);
  let grid = '';
  for (let t = minT; t <= maxT; t += 2) grid += `<line x1="${left}" y1="${y(t)}" x2="${width-right}" y2="${y(t)}"/><text x="0" y="${y(t)+4}">${t}°</text>`;
  for (let h = 0; h <= 24; h += 6) grid += `<text x="${x(h)}" y="${height-5}" text-anchor="middle">${String(h).padStart(2,'0')}:00</text>`;
  const routine = schedule();
  const awayBand = routine.active ? `<rect class="away-band" x="${x(routine.start)}" y="${top}" width="${x(routine.end)-x(routine.start)}" height="${height-top-bottom}"/><text class="away-label" x="${x(routine.start)+8}" y="${top+16}">AWAY</text>` : '';
  $('temperature-chart').innerHTML = `<svg viewBox="0 0 ${width} ${height}" aria-hidden="true"><g class="grid">${grid}</g>${awayBand}<path class="target-line" d="${pathFor(setback.points,'target',x,y)}"/><path class="steady-line" d="${pathFor(steady.points,'indoor',x,y)}"/><path class="setback-line" d="${pathFor(setback.points,'indoor',x,y)}"/></svg>`;
}

function showUsageCheck(steady, setback) {
  const measured = $('observed-kg');
  if (measured.value === '' || !measured.validity.valid) {
    $('usage-comparison').textContent = 'Enter a measured daily total to compare it with the estimate.';
    return;
  }
  const estimate = $('observed-plan').value === 'setback' ? setback.pellets : steady.pellets;
  const difference = Number(measured.value) - estimate;
  $('usage-comparison').textContent = `Model estimate: ${estimate.toFixed(1)} kg. Actual use was ${Math.abs(difference).toFixed(1)} kg ${difference >= 0 ? 'above' : 'below'} the estimate. Repeat on several comparable days before adjusting assumptions.`;
}

function restoreSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || '{}');
    for (const input of inputs) {
      if (typeof saved[input.id] !== 'string') continue;
      const original = input.value;
      input.value = saved[input.id];
      if (!input.validity.valid || (input.tagName === 'SELECT' && !input.value)) input.value = original;
    }
  } catch {
    $('settings-status').textContent = 'Settings are available for this visit only.';
  }
}

function saveSettings() {
  try {
    const saved = Object.fromEntries(inputs.filter(input => input.validity.valid).map(input => [input.id, input.value]));
    localStorage.setItem(storageKey, JSON.stringify(saved));
  } catch {
    $('settings-status').textContent = 'Settings are available for this visit only.';
  }
}

function update() {
  ['area','outside','comfort','away-temp','efficiency','people','showers','shower-minutes','shower-flow','other-water','baths','cold-water','water-loss','fill','reserve','preheat'].forEach(id => $(`${id}-out`).textContent = $(id).value);
  const grantSelected = $('appliance').value === 'grant';
  $('boiler-summary').textContent = grantSelected ? 'Grant tested output: 6.5–26.3 kW. Net efficiency: 96.4–97.4% under test conditions. Confirm whether your hopper holds 110 or 200 kg.' : 'Enter the output, efficiency and hopper capacity of your appliance.';
  const loadedPellets = numericInput('hopper') * +$('fill').value / 100;
  const reserve = +$('reserve').value;
  $('hopper-summary').textContent = `${loadedPellets.toFixed(0)} kg loaded · ${Math.max(0, loadedPellets - reserve).toFixed(0)} kg available before planned refill.`;
  const steady = model('steady');
  const setback = model('setback');
  const water = hotWaterDemand();
  steady.pellets += water.pellets;
  setback.pellets += water.pellets;
  const waterCost = money(water.pellets * numericInput('bag-price') / 15);
  $('water-summary').textContent = `${water.showers} showers · ${Math.round(water.litres)} litres/day · ${water.totalHeat.toFixed(1)} kWh/day of water heating${water.pelletHeated ? ` · ${water.pellets.toFixed(1)} kg pellets (${waterCost})` : ' · supplied separately from the pellet heater'}.`;
  showResult('steady', steady, water); showResult('setback', setback, water);
  const saving = steady.pellets > 0 ? (steady.pellets - setback.pellets) / steady.pellets * 100 : 0;
  const savingKg = steady.pellets - setback.pellets;
  const shortfall = setback.comfort - setback.recoveryTemp;
  const routine = schedule();
  const dailyCostDifference = savingKg * numericInput('bag-price') / 15;
  const direction = savingKg >= 0 ? 'less' : 'more';
  $('daily-difference').textContent = `${Math.abs(savingKg).toFixed(1)} kg ${direction} · ${money(Math.abs(dailyCostDifference))}`;
  $('monthly-difference').textContent = `${money(Math.abs(dailyCostDifference * 30))} ${direction}`;
  $('home-temperature').textContent = routine.active ? `${setback.recoveryTemp.toFixed(1)}°C` : 'Home all day';
  if (!routine.active) {
    $('verdict-title').textContent = 'Both plans keep the house steady.';
    $('verdict-copy').textContent = $('day-routine').value === 'home' ? 'Someone is home during the day, so there is no daytime setback.' : 'Choose a home time later than the leave time to compare a daytime setback.';
  } else if (shortfall > .6) {
    $('verdict-title').textContent = 'The deep setback looks too slow.';
    $('verdict-copy').textContent = `It is about ${shortfall.toFixed(1)}°C below target at home time. Try a warmer away temperature, start recovery earlier, or check the heater’s real maximum output.`;
  } else if (saving > 3) {
    $('verdict-title').textContent = `The setback uses about ${Math.round(saving)}% less.`;
    $('verdict-copy').textContent = `That is roughly ${savingKg.toFixed(1)} kg fewer pellets per modelled day, while recovering close to the comfort target. Test a modest version for a week before going deeper.`;
  } else if (saving < -3) {
    $('verdict-title').textContent = 'Steady heating uses less fuel in this estimate.';
    $('verdict-copy').textContent = 'The scheduled plan uses more fuel under these assumptions. Try a smaller setback and compare measured usage.';
  } else {
    $('verdict-title').textContent = 'There is little between these plans.';
    $('verdict-copy').textContent = 'The estimated difference in total daily fuel is small. Hot water demand is included equally in both plans.';
  }
  const loadAtComfort = steady.heatLoss * (steady.comfort - +$('outside').value);
  const sizing = steady.maxPower < loadAtComfort ? ' The entered heater output may be too low for this building estimate.' : loadAtComfort < numericInput('min-output') ? ' Demand is below minimum output, so the boiler may cycle.' : '';
  $('confidence').textContent = `Indicative only. Estimated heat needed at comfort: ${loadAtComfort.toFixed(1)} kW.${sizing}`;
  $('schedule-summary').textContent = routine.active ? `Plan B cools the house while everyone is out, with a warm-up period of up to ${$('preheat').value} hours.` : 'No daytime setback is simulated.';
  $('chart-note').textContent = routine.active ? `The shaded band is the away period. “Home by” is ${$('away-end').value}; the setback plan starts recovery before then.` : 'Both plans maintain the comfort temperature throughout the day.';
  drawChart(steady, setback);
  showUsageCheck(steady, setback);
}

restoreSettings();
inputs.forEach(input => input.addEventListener('input', () => {
  update();
  saveSettings();
}));
$('appliance').addEventListener('change', () => {
  if ($('appliance').value === 'grant') {
    $('min-output').value = 6.5;
    $('max-output').value = 26.3;
    $('efficiency').value = 96.4;
    $('hopper').value = 110;
    $('reserve').value = 20;
    update();
    saveSettings();
  }
});
$('reset-settings').addEventListener('click', () => {
  $('heating-form').reset();
  $('observed-plan').selectedIndex = 0;
  $('observed-kg').value = '';
  update();
  saveSettings();
});
$('heating-form').addEventListener('submit', event => event.preventDefault());
$('trial-days').innerHTML = Array.from({ length: 14 }, (_, day) => `<tr><th scope="row">${day + 1}</th>${'<td></td>'.repeat(5)}</tr>`).join('');
$('print-plan').addEventListener('click', () => window.print());
update();
