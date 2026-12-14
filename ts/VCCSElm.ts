/*
    Copyright (C) Paul Falstad

    This file is part of CircuitJS1.

    CircuitJS1 is free software: you can redistribute it and/or modify
    it under the terms of the GNU General Public License as published by
    the Free Software Foundation, either version 2 of the License, or
    (at your option) any later version.

    CircuitJS1 is distributed in the hope that it will be useful,
    but WITHOUT ANY WARRANTY; without even the implied warranty of
    MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
    GNU General Public License for more details.

    You should have received a copy of the GNU General Public License
    along with CircuitJS1.  If not, see <http://www.gnu.org/licenses/>.
*/

import { ChipElm, Pin } from "./ChipElm";
import { CircuitNode } from "./CircuitNode";
import { CircuitElm } from "./CircuitElm";
import { VoltageSource } from "./VoltageSource";
import { StringTokenizer } from "./StringTokenizer";
import { CustomLogicModel } from "./CustomLogicModel";
import { EditInfo } from "./EditInfo";
import { Choice } from "./Choice";
import { Graphics } from "./Graphics";
import { Color } from "./Color";
import { Font } from "./Font";
import { CircuitXMLSerializer } from "./CircuitXMLSerializer";
import { CircuitXMLDeserializer } from "./CircuitXMLDeserializer";
import { Locale } from "./Locale";
import { FindPathInfo } from "./FindPathInfo";
import { Expr, ExprState } from "./Expr";
import { ExprEngine } from "./ExprEngine";
import { SimulationManager } from "./SimulationManager";
import { parseIntStrict } from "./NumberParse";
import { HookRegistry } from "./HookRegistry";

export class VCCSElm extends ChipElm {
    gain: number = 0;
    inputCount: number;
    broken: boolean = false;
    // 0 = the diamond symbol, 1 = the classic box with the pin letters. Saved
    // with the element, so each schematic keeps the look it was drawn with.
    symbolStyle: number = 0;
    static readonly SYMBOL_MODERN = 0;
    static readonly SYMBOL_CLASSIC = 1;

    // the expression, its v()/i() references and the numeric Jacobian all live here
    engine: ExprEngine = new ExprEngine(this);

    get expr(): Expr | null { return this.engine.expr; }
    get exprState(): ExprState { return this.engine.state; }
    get exprString(): string { return this.engine.exprString; }
    set exprString(s: string) { this.engine.exprString = s; }

    constructor(xx: number, yy: number);
    constructor(xa: number, ya: number, xb: number, yb: number, f: number, st: StringTokenizer);
    constructor(xa: number, ya: number, xb?: number, yb?: number, f?: number, st?: StringTokenizer) {
        if (xb === undefined) {
            super(xa, ya);
            this.inputCount = 2;
            this.exprString = ".1*(a-b)";
            this.parseExpr();
            this.setupPins();
        } else {
            super(xa, ya, xb, yb!, f!, st!);
            this.inputCount = parseIntStrict(st!.nextToken());
            this.exprString = CustomLogicModel.unescape(st!.nextToken());
            if (st!.hasMoreTokens())
                this.symbolStyle = parseIntStrict(st!.nextToken());
            this.parseExpr();
            this.setupPins();
        }
    }

    dumpXml(doc: Document, elem: Element): void {
        super.dumpXml(doc, elem);
        CircuitXMLSerializer.dumpAttr(elem, "ic", this.inputCount);
        CircuitXMLSerializer.dumpAttr(elem, "ex", this.exprString);
        if (this.symbolStyle !== VCCSElm.SYMBOL_MODERN)
            CircuitXMLSerializer.dumpAttr(elem, "sy", this.symbolStyle);
    }

    undumpXml(xml: CircuitXMLDeserializer): void {
        super.undumpXml(xml);
        this.inputCount = xml.parseIntAttr("ic", this.inputCount);
        this.exprString = xml.parseStringAttr("ex", this.exprString);
        this.symbolStyle = xml.parseIntAttr("sy", VCCSElm.SYMBOL_MODERN);
        this.parseExpr();
        this.setupPins();
    }

    setupPins(): void {
        if (!this.inputCount)
	    this.inputCount = 0;
        this.sizeX = 2;
        this.sizeY = this.inputCount > 2 ? this.inputCount : 2;
        this.pins = new Array(this.inputCount + 2);
        for (let i = 0; i !== this.inputCount; i++)
            this.pins[i] = new Pin(this, i, ChipElm.SIDE_W, String.fromCharCode(65 + i)); // 'A'+i
        this.pins[this.inputCount]     = new Pin(this, 0, ChipElm.SIDE_E, "C+");
        this.pins[this.inputCount + 1] = new Pin(this, 1, ChipElm.SIDE_E, "C-");
        this.allocExprArrays();
        this.allocNodes();
    }

    // (re)size the engine's arrays for our current pin input count.  called from
    // setupPins() and parseExpr(), since either can change the input count.
    // ChipElm's constructor calls setupPins() before our field initializers have run,
    // so the engine may not exist yet; our own constructor calls parseExpr() afterwards.
    protected allocExprArrays(): void {
        if (this.engine != null)
            this.engine.alloc(this.getPinExprInputCount());
    }

    getRefNodeCount(): number { return this.engine ? this.engine.getRefNodeCount() : 0; }

    resolveExprRefs(elmList: CircuitElm[]): void { this.engine.resolveRefs(elmList); }

    setParentList(elmList: CircuitElm[]): void {
        super.setParentList(elmList);
        // inside a subcircuit our references came in as node numbers, so an i() reference
        // still needs its element found; at the top level this is already done
        this.engine.resolveRefElmsByNode(elmList);
    }

    // number of expression inputs driven by pin voltages.  0 for the current-controlled
    // subclasses, whose pin inputs are currents they load into the state themselves.
    protected getPinExprInputCount(): number { return this.inputCount ? this.inputCount : 0; }

    getChipName(): string { return "VCCS~"; }
    nonLinear(): boolean { return true; }
    isDigitalChip(): boolean { return false; }

    stamp(): void {
        const sim = SimulationManager.theSim;
        sim.stampNonLinear(this.nodes[this.inputCount]);
        sim.stampNonLinear(this.nodes[this.inputCount + 1]);
    }

    protected sign(a: number, b: number): number {
        return a > 0 ? b : -b;
    }

    protected getConvergeLimit(): number {
        const sim = SimulationManager.theSim;
        if (sim.subIterations < 10)   return 0.001;
        if (sim.subIterations < 200)  return 0.01;
        return 0.1;
    }

    hasCurrentOutput(): boolean { return true; }

    getOutputNode(n: number): CircuitNode {
        return this.nodes[n + this.inputCount];
    }

    doStep(): void {
        const sim = SimulationManager.theSim;

        if (this.broken) {
            this.pins[this.inputCount].current = 0;
            this.pins[this.inputCount + 1].current = 0;
            sim.stampResistor(this.nodes[this.inputCount], this.nodes[this.inputCount + 1], 1e8);
            return;
        }

        // check convergence
        if (!this.engine.checkConvergence(this.getConvergeLimit()))
            sim.converged = false;

        if (this.expr != null) {
            const rs = this.engine.evalAndStamp(true);
            const v0 = this.engine.value;
            sim.stampCurrentSource(this.nodes[this.inputCount], this.nodes[this.inputCount + 1], rs);
            this.pins[this.inputCount].current     = -v0;
            this.pins[this.inputCount + 1].current = v0;
        }

        this.engine.saveInputs();
    }

    // our output is a current source from C+ to C-
    stampInputDerivative(pos: CircuitNode, neg: CircuitNode, dx: number): void {
        SimulationManager.theSim.stampVCCurrentSource(
            this.nodes[this.inputCount], this.nodes[this.inputCount + 1], pos, neg, dx);
    }

    stampInputDerivativeVS(vs: VoltageSource, dx: number): void {
        SimulationManager.theSim.stampCCCS(
            this.nodes[this.inputCount], this.nodes[this.inputCount + 1], vs, dx);
    }

    stepFinished(): void {
        this.exprState.updateLastValues(this.pins[this.inputCount].current);
    }

    draw(g: Graphics): void {
        this.drawChip(g);
    }

    // The textbook symbol for a dependent source is a diamond, with the + V - of a
    // voltage output (or an arrow for a current output) inside it. Only the two-input
    // form is drawn that way: a function block with more inputs keeps the plain box,
    // because a diamond full of pins cannot be read.
    protected usesDiamondSymbol(): boolean {
        return this.inputCount === 2 && this.symbolStyle === VCCSElm.SYMBOL_MODERN;
    }

    // The diamond, its traces, its glyph and its labels all use the grey of the other
    // source symbols, so a dependent source reads like a source at a glance.
    static readonly SYMBOL_COLOR = Color.gray;

    // colour of the whole modern symbol, this class's pin traces included
    symbolColor(): Color | null {
        return this.usesDiamondSymbol() ? VCCSElm.SYMBOL_COLOR : null;
    }

    // true for VCCS and CCCS, whose output is a current source
    protected outputsCurrent(): boolean { return true; }

    // true for CCVS and CCCS, whose input is a current
    protected controlIsCurrent(): boolean { return false; }

    // the diamond's + V - (or arrow) says what the pins mean, so the pin text would
    // only clutter it
    shouldDrawPinText(_p: Pin): boolean { return !this.usesDiamondSymbol(); }

    drawBody(g: Graphics): void {
        if (!this.usesDiamondSymbol()) {
            super.drawBody(g);
            return;
        }
        const cx = (this.rectPointsX[0] + this.rectPointsX[2]) / 2;
        const cy = (this.rectPointsY[0] + this.rectPointsY[2]) / 2;
        const hw = (this.rectPointsX[2] - this.rectPointsX[0]) / 2;
        const hh = (this.rectPointsY[2] - this.rectPointsY[0]) / 2;
        g.setColor(this.needsHighlight() ? CircuitElm.selectColor : VCCSElm.SYMBOL_COLOR);
        // The pins cannot move side without detaching every wire already drawn to these
        // parts, so the output pair is angled to the two tips of the diamond instead. The
        // symbol turns with the element, so this reads the pins rather than assuming the
        // unrotated layout, which is what used to get mangled.
        const plus = this.pins[this.inputCount];
        const horizontal = Math.abs(plus.stub.x - cx) > Math.abs(plus.stub.y - cy);
        for (let i = 0; i !== this.getPostCount(); i++) {
            const p = this.pins[i];
            if (p.busZ > 0)
                continue;
            if (i < this.inputCount) {
                // control pin: run to the sloping edge along the line from the centre
                const dx = p.stub.x - cx, dy = p.stub.y - cy;
                const t = 1 / (Math.abs(dx) / hw + Math.abs(dy) / hh);
                CircuitElm.drawThickLine(g, p.stub.x, p.stub.y, cx + dx * t, cy + dy * t);
            } else {
                // output pin: run to the tip on its own side of the axis
                const tip = this.outputTip(p, horizontal, cx, cy, hw, hh);
                CircuitElm.drawThickLine(g, p.stub.x, p.stub.y, tip.x, tip.y);
            }
        }
        CircuitElm.drawThickPolygon(g, [cx - hw, cx, cx + hw, cx], [cy, cy - hh, cy, cy + hh], 4);
        this.drawControlGlyph(g, cx, cy, hw, hh, horizontal);
        this.drawControlLabels(g, cx, cy, horizontal);
    }

    // the diamond tip that the given output pin feeds: the one on its side of the axis
    private outputTip(p: Pin, horizontal: boolean, cx: number, cy: number, hw: number, hh: number) {
        if (horizontal)
            return { x: cx, y: (p.stub.y < cy) ? cy - hh : cy + hh };
        return { x: (p.stub.x < cx) ? cx - hw : cx + hw, y: cy };
    }

    // + and - for a voltage output, an arrow for a current output, pointing at the + tip
    protected drawControlGlyph(g: Graphics, cx: number, cy: number, hw: number, hh: number, horizontal: boolean): void {
        g.setFont(new Font("normal", 0, Math.round(9 * this.csize)));
        const asc = g.currentFontSize;
        const tip = this.outputTip(this.pins[this.inputCount], horizontal, cx, cy, hw, hh);
        const dist = Math.hypot(tip.x - cx, tip.y - cy);
        const dx = (tip.x - cx) / dist, dy = (tip.y - cy) / dist;
        const len = dist / 2;
        if (this.outputsCurrent()) {
            const x2 = cx + dx * len, y2 = cy + dy * len;
            CircuitElm.drawThickLine(g, cx - dx * len, cy - dy * len, x2, y2);
            CircuitElm.drawThickLine(g, x2, y2, x2 - dx * len / 2 + dy * len / 2, y2 - dy * len / 2 - dx * len / 2);
            CircuitElm.drawThickLine(g, x2, y2, x2 - dx * len / 2 - dy * len / 2, y2 - dy * len / 2 + dx * len / 2);
            return;
        }
        const plusX = cx + dx * len, plusY = cy + dy * len;
        const minusX = cx - dx * len, minusY = cy - dy * len;
        g.drawString("+", plusX - g.context.measureText("+").width / 2, plusY + asc / 3);
        g.drawString("-", minusX - g.context.measureText("-").width / 2, minusY + asc / 3);
    }

    // Name the controlling nodes outside the symbol (+v_x or +i_x and so on), so the two
    // kinds of controlled source still read differently when both are drawn as a diamond.
    protected drawControlLabels(g: Graphics, cx: number, cy: number, horizontal: boolean): void {
        const kind = this.controlIsCurrent() ? "i" : "v";
        const fs = Math.round(9 * this.csize);
        const sub = Math.round(fs * .7);
        for (let i = 0; i !== this.inputCount && i !== 2; i++) {
            const p = this.pins[i];
            g.setFont(new Font("normal", 0, fs));
            const text = (i === 0 ? "+" : "-") + kind;
            const w = g.context.measureText(text).width;
            let x: number, y: number;
            if (horizontal) {
                // beside the pin, on the side facing away from the symbol
                x = (p.post.x < cx) ? p.post.x - w - sub - 3 : p.post.x + 3;
                y = p.post.y + g.currentFontSize / 3;
            } else {
                // above or below the pin, clear of the stem
                x = p.post.x - (w + sub) / 2;
                y = (p.post.y < cy) ? p.post.y - 4 : p.post.y + 4 + g.currentFontSize;
            }
            g.drawString(text, x, y);
            g.setFont(new Font("normal", 0, sub));
            g.drawString("x", x + w + 1, y + g.currentFontSize / 2);
        }
    }

    getPostCount(): number { return this.inputCount + 2; }
    getVoltageSourceCount(): number { return 0; }
    allowsPinLayout(): boolean { return false; }
    getDumpType(): number { return 213; }

    getConnection(n1: number, n2: number): boolean {
        return this.comparePair(this.inputCount, this.inputCount + 1, n1, n2);
    }

    getMatrixConnection(_n1: number, _n2: number): boolean { return true; }

    hasGroundConnection(_n1: number): boolean { return false; }

    getChipEditInfo(n: number): EditInfo | null {
        if (n === 0) {
            const ei = new EditInfo(EditInfo.makeLink("customfunction.html", "Output Function"), 0, -1, -1);
            ei.text = this.exprString;
            ei.disallowSliders();
            return ei;
        }
        if (n === 1)
            return new EditInfo("# of Inputs", this.inputCount, 1, 8).setDimensionless();
        // only the two-input form has a diamond to switch away from
        if (n === 2 && this.inputCount === 2) {
            const ei = new EditInfo("Symbol", 0, -1, -1);
            ei.choice = new Choice();
            ei.choice.add(Locale.LS("Modern"));
            ei.choice.add(Locale.LS("Classic"));
            ei.choice.select(this.symbolStyle);
            return ei;
        }
        return null;
    }

    setChipEditValue(n: number, ei: EditInfo): void {
        if (n === 0) {
            this.exprString = ei.textf!.value;
            this.parseExpr(ei);
            return;
        }
        if (n === 1) {
            if (ei.value < 0 || ei.value > 8) return;
            this.inputCount = Math.round(ei.value);
            this.setupPins();
            this.allocNodes();
            this.setPoints();
            return;
        }
        if (n === 2)
            this.symbolStyle = ei.choice!.getSelectedIndex();
    }

    setExpr(exprStr: string): void {
        this.exprString = exprStr;
        this.parseExpr();
    }

    parseExpr(ei?: EditInfo): void {
        const err = this.engine.parse(this.exprString);
        // v()/i() references change our node count, so resize before anyone reads it
        this.allocExprArrays();
        this.allocNodes();
        if (err != null && ei != null) {
            ei.setErrorFieldName("Output Function");
            ei.setError(Locale.LS("Parse error in expression") + ": " + this.exprString + ": " + err);
        }
    }

    getInfo(arr: string[]): void {
        super.getInfo(arr);
        let i = 0;
        while (arr[i] != null) i++;
        arr[i] = "I = " + VCCSElm.getCurrentText(this.pins[this.inputCount].current);
        this.addRefNodeInfo(arr, i + 1);
    }

    // report any v()/i() reference we couldn't resolve
    protected addRefNodeInfo(arr: string[], i: number): void {
        this.engine.addUnresolvedInfo(arr, i);
    }

    reset(): void {
        super.reset();
        this.engine.reset();
    }

    validate(): boolean {
        const fpi = new FindPathInfo(FindPathInfo.INDUCT, this, this.getOutputNode(0), SimulationManager.theSim);
        if (this.hasCurrentOutput() && !fpi.findPath(this.getOutputNode(1)))
            this.broken = true;
        else
            this.broken = false;
        return true;
    }
}
